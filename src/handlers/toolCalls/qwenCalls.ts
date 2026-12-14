/** Qwen3-Coder's <function=…><parameter=…> calls, and calls swallowed into one */

import { jsonEnd, parseJson } from "./jsonRepair";
import { normalizeToolNameAndServer } from "./normalizeArgs";
import { isRecord, type ToolCallRequest } from "./types";

/**
 * The Qwen3-Coder call body: <function=NAME> with <parameter=KEY>VALUE
 * </parameter> elements. Bonsai 2 27B (Qwen 3.5's architecture) falls back
 * on it now and then instead of SHIELD's format (2026-10-29). A value that
 * is a JSON array or object (edit_file's edits) is parsed; anything else is
 * kept as text, less the line break the format puts around it. Null when
 * the body is not this format.
 */
export function qwenCoderCall(body: string): ToolCallRequest | null {
  const fn = body.match(/<function="?([\w.-]+)"?>/);
  if (!fn?.[1]) return null;
  const args: Record<string, unknown> = {};
  for (const [, key, raw] of body.matchAll(
    /<parameter="?([\w-]+)"?>([\s\S]*?)<\/parameter>/g
  )) {
    const value = raw!.replace(/^\n/, "").replace(/\n$/, "");
    const trimmed = value.trim();
    const parsed =
      trimmed.startsWith("[") || trimmed.startsWith("{")
        ? parseJson(trimmed)
        : null;
    args[key!] = parsed ?? value;
  }
  // No <parameter> elements but a JSON object: `<function=read_file>
  // {"path": "..."}</function>`. MiMo V2.6 9B wrote every call this way;
  // read as empty, the path was missing, and the model went on to guess
  // other tool names (8 failed calls, 2026-11-13)
  if (Object.keys(args).length === 0) {
    const after = body.slice(fn.index! + fn[0].length);
    const json = after.replace(/<\/function>[\s\S]*$/, "").trim();
    const parsed = json.startsWith("{") ? parseJson(json) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      Object.assign(args, parsed);
    }
  }
  const named = normalizeToolNameAndServer(fn[1]);
  return {
    serverName: named.serverName,
    tool: named.tool,
    arguments: args,
    format: "xml",
  };
}

/**
 * Where a run-on value starts writing the next turn: SHIELD's result
 * framing, the template's, or a chat marker (IQ1_M wrote "You executed 1
 * tool call(s). Here are the results" with a made-up file, 2026-11-05)
 */
const IMAGINED_TURN =
  /<tool_result|<tool_response>|You executed \d+ tool call|<\|im_(?:start|end)\|>/;

/**
 * Calls llama-server swallowed into one argument. Its Qwen 3.8 parser ends a
 * value at "\n</parameter>"; when the model left out that line break
 * (`…Checklists.md</parameter>`), the value ran on through the next calls
 * of the reply, and the file was not found (2 of 3 replays of SHIELD's first
 * request, IQ1_M on prism-b12128, 2026-11-05). The value is cut at the
 * first </parameter>, keys after it (read out of the run-on text) are
 * dropped, and the calls in the rest come back as calls of their own.
 * Parameters of the same call in the run-on are kept: append_file's content
 * was in the path, after `<parameter="content">` (2026-11-05).
 */
export function splitLeakedQwenCalls(args: Record<string, unknown>): {
  args: Record<string, unknown>;
  calls: ToolCallRequest[];
} {
  const keys = Object.keys(args);
  const leaked = keys.findIndex(
    (key) =>
      typeof args[key] === "string" &&
      (args[key] as string).includes("</parameter>")
  );
  if (leaked < 0) return { args, calls: [] };
  const key = keys[leaked]!;
  const value = args[key] as string;
  const end = value.indexOf("</parameter>");
  const kept: Record<string, unknown> = {};
  for (const k of keys.slice(0, leaked)) kept[k] = args[k];
  kept[key] = value.slice(0, end).replace(/\n$/, "");

  // Run on far enough, it writes the tool's result itself, then calls made
  // on that invented result: only the calls before it are kept
  const rest = value.slice(end);
  const ownEnd = rest.search(/<\/function>|<tool_call>|<\/tool_call>/);
  const own = ownEnd < 0 ? rest : rest.slice(0, ownEnd);
  for (const [, name, raw] of own.matchAll(
    /<parameter="?([\w-]+)"?>([\s\S]*?)(?=<\/parameter>|<parameter=|$)/g
  )) {
    if (!(name! in kept)) {
      kept[name!] = raw!.replace(/^\n/, "").replace(/\n$/, "");
    }
  }
  const imagined = rest.search(IMAGINED_TURN);
  const calls: ToolCallRequest[] = [];
  for (const segment of (imagined < 0 ? rest : rest.slice(0, imagined))
    .split("<tool_call>")
    .slice(1)) {
    // The run-on value ends inside the last call: close what it left open
    let body = segment.replace(/<\/tool_call>[\s\S]*$/, "");
    const opened = body.match(/<parameter=/g)?.length ?? 0;
    const closed = body.match(/<\/parameter>/g)?.length ?? 0;
    if (opened > closed) body += "</parameter>";
    const call = qwenCoderCall(body);
    if (call) calls.push(call);
  }
  return { args: kept, calls };
}

const textCall = (server: string, tool: string, args: unknown) =>
  `<tool_call>\n<server>${server}</server>\n<tool>${tool}</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>\n`;

/**
 * Rewrites a call with swallowed calls (splitLeakedQwenCalls) as separate
 * calls in SHIELD's form, before the reply is split into calls: the run-on
 * value holds </tool_call> itself, which would end the call inside it.
 *
 * The arguments end where their JSON does, not at the first </arguments>:
 * the run-on value can hold calls in SHIELD's form too, escaped, and ended
 * there the rest of it was left in the reply and read as calls of its own,
 * with paths starting "\\n" and "tail": "\\n30" (Qwen3.8 IQ1_M,
 * 2026-11-05). A value cut off before its closing quote runs to the end.
 */
export function unswallowQwenCalls(content: string): string {
  if (!content.includes("</parameter>")) return content;
  const head =
    /<tool_call>\s*(?:<server>([^<]*)<\/server>\s*)?<tool>([^<]+)<\/tool>\s*<arguments>/g;
  let out = "";
  let from = 0;
  for (let m = head.exec(content); m; m = head.exec(content)) {
    const open = m.index + m[0].length;
    // Not JSON: up to the first </arguments>, as any call is read
    const close =
      jsonEnd(content, open) ?? content.indexOf("</arguments>", open);
    if (close < 0) continue;
    const body = content
      .slice(open, close)
      .replace(/<\/arguments>\s*(?:<\/tool_call>\s*)?$/, "");
    if (!body.includes("</parameter>")) continue;
    const parsed = parseJson(body.trim(), true);
    if (!isRecord(parsed)) continue;
    const { args, calls } = splitLeakedQwenCalls(parsed);
    if (args === parsed) continue;
    const after =
      close +
      (content
        .slice(close)
        .match(/^\s*<\/arguments>\s*(?:<\/tool_call>\s*)?/)?.[0].length ?? 0);
    out +=
      content.slice(from, m.index) +
      textCall(m[1]?.trim() || "filesystem", m[2]!.trim(), args) +
      calls.map((c) => textCall(c.serverName, c.tool, c.arguments)).join("");
    from = after;
    head.lastIndex = after;
  }
  return out + content.slice(from);
}
