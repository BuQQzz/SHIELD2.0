/**
 * Tool Call Parsing
 *
 * Parses OpenAI-style and XML-style tool calls into a normalized request shape.
 */

import { stoppedForLooping } from "../utils/loopGuard";
import { normaliseDsml, splitToolCallName, withoutDsmlTags } from "./dsml";
import { connectorServerName, splitConnectorTool } from "../config/connectors";
import { fromBashCall } from "../config/bashTool";

export interface ToolCallRequest {
  serverName: string;
  tool: string;
  arguments: Record<string, unknown>;
  callId?: string;
  format?: "xml" | "openai";
  /**
   * Set when the model supplied arguments that could not be parsed. The call
   * must not run: executing it with `{}` makes the tool report a missing
   * parameter and hides the real problem from the model.
   */
  argumentsError?: string;
}

/** Set on the stand-in for a call the reply ended in the middle of */
export const CUT_OFF_ERROR_PREFIX = "The tool call was cut off";
export const UNREADABLE_ERROR_PREFIX = "The tool call could not be read";
export const COPIED_NOTE_ERROR_PREFIX =
  "The tool call copied one of SHIELD's notes";

/** Gemma 4's native tool markers are not part of SHIELD's XML tool protocol. */
export const UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE =
  "SHIELD could not run this tool request because the model used an unsupported native tool-call format. No tool call from this reply was executed.";

export function hasUnsupportedNativeToolCall(content: string): boolean {
  return /<\|tool_call>|<tool_call\|>/.test(content);
}

export interface ExtractToolCallOptions {
  enableOpenAIToolCalls?: boolean;
  enableXmlToolCalls?: boolean;
}

interface ToolCallJsonObject {
  id?: string;
  function?: {
    name?: string;
    arguments?: unknown;
  };
  name?: string;
  arguments?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const VALID_JSON_ESCAPES = `"\\/bfnrtu`;

/**
 * Make string literals in almost-JSON legal.
 *
 * Models writing multi-line values (file content, edit_file oldText/newText)
 * routinely put raw line breaks inside JSON strings, and sometimes single
 * backslashes in Windows paths. Both make JSON.parse throw. Only characters
 * inside string literals are touched, so structure is never rewritten.
 */
export function repairJsonStrings(input: string): string {
  let out = "";
  let inString = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }

    if (ch === "\\") {
      const next = input[i + 1];
      if (next !== undefined && VALID_JSON_ESCAPES.includes(next)) {
        out += ch + next;
        i++;
      } else {
        out += "\\\\"; // stray backslash, e.g. C:\Users
      }
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else {
      out += ch;
    }
  }

  return out;
}

/**
 * What may follow a quote that really closes a string: the end, `}`, `]`,
 * `:`, or a comma and then another value. `, "b")` is not a next value, so
 * the quotes in `f("a", "b")` stay text.
 */
const AFTER_CLOSING_QUOTE =
  /^\s*(?:$|[}\]:]|,\s*(?:"[^"\\\n]*"\s*[:,\]}]|[{[\-\d]|true|false|null))/;

/**
 * Escape double quotes that sit inside a string value.
 *
 * Writing a whole source file as a JSON string, Qwen3-Coder escaped most
 * quotes but not those in HTML inside JS template literals:
 * `<img src="${item.url}" alt="${item.title}">`. The first bare quote ended
 * the string and the call failed twice (write_file and edit_file of app.js,
 * 2026-09-24). A quote counts as closing only when valid JSON can follow it.
 * Used only after a strict parse and repairJsonStrings have both failed.
 */
export function escapeStrayQuotes(input: string): string {
  let out = "";
  let inString = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }

    if (ch === "\\") {
      out += ch + (input[i + 1] ?? "");
      i++;
      continue;
    }

    if (ch === '"') {
      if (AFTER_CLOSING_QUOTE.test(input.slice(i + 1, i + 200))) {
        inString = false;
        out += ch;
      } else {
        out += '\\"';
      }
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * A complete JSON object or array followed only by stray closing brackets,
 * with the strays removed; otherwise null.
 *
 * Qwen3-Coder ended three write_file calls in a row with `..."}\n}` - valid
 * arguments plus one extra brace. Told "not valid JSON", it sent the same
 * call again each time (setup.sh, setup.bat, 2026-09-24).
 */
export function dropTrailingClosers(input: string): string | null {
  const text = input.trim();
  if (text[0] !== "{" && text[0] !== "[") return null;

  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        const rest = text.slice(i + 1);
        return /^[\s}\]]+$/.test(rest) ? text.slice(0, i + 1) : null;
      }
    }
  }
  return null;
}

/**
 * Close what was left open, outside string literals: a `]` or `}` that does
 * not match the innermost open bracket first closes that one, and whatever
 * is still open at the end is closed.
 *
 * Bonsai 27B wrote edit_file as `"edits":[{"oldText":"...","newText":"..."]}`
 * - the edit object never closed - three times in a row, and each time was
 * told "not valid JSON" and sent the same shape again (2026-10-20).
 *
 * With `closeString`, a string still open at the end is closed first.
 * Bonsai 27B ended three write_file calls in a row with the whole file and
 * then `\n</arguments>`, never closing the content string or the object
 * (2026-10-27). Only for arguments the model ended itself, inside a whole
 * call block: a reply cut off mid-string goes to cutOffToolCall instead.
 */
export function closeOpenBrackets(
  input: string,
  { closeString = false }: { closeString?: boolean } = {}
): string | null {
  const stack: string[] = [];
  let out = "";
  let inString = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += input[i + 1] ?? "";
        i++;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]");
      out += ch;
    } else if (ch === "}" || ch === "]") {
      // close the brackets that are still open inside this one
      while (stack.length > 0 && stack[stack.length - 1] !== ch) {
        if (!stack.includes(ch)) return null; // a closer with nothing to close
        out += stack.pop();
      }
      if (stack.length === 0) return null;
      stack.pop();
      out += ch;
    } else {
      out += ch;
    }
  }
  if (inString) {
    if (!closeString) return null;
    out += '"';
  }
  return out + stack.reverse().join("");
}

/**
 * A final string that ends `\"}` : the model escaped the quote that closes
 * the last string, so the object never closes. The orchestrator of an agent
 * team (Bonsai 27B) wrote its delegate task this way and sent the same call
 * eleven times (2026-10-22). Nothing valid ends that way, so the escaped
 * quote is the closing one. Null when the input does not end like that.
 */
export function unescapeClosingQuote(input: string): string | null {
  const match = /\\"(\s*[}\]]+\s*)$/.exec(input);
  if (!match) return null;
  return `${input.slice(0, match.index)}"${match[1]}`;
}

/**
 * A key whose quotes around the colon were escaped: `,"reason\":\"Runs…`.
 * Bonsai 27B agents wrote run_command this way in three team runs
 * (2026-10-21); escapeStrayQuotes then took the quote after the command for
 * text and ran `bash test.sh","reason":"Runs…` as the command. Only a key
 * that opens with a bare quote after `{` or `,` is touched, so escaped JSON
 * inside a value (`,\"c\":\"`) stays as it is. Null when there is none.
 */
export function unescapeKeyQuotes(input: string): string | null {
  const pattern = /([{,]\s*")([A-Za-z_][\w-]*)\\":\s*\\"/g;
  if (!pattern.test(input)) return null;
  return input.replace(pattern, '$1$2":"');
}

/**
 * `finished`: the model ended the arguments itself, so a string left open
 * at the end may be closed (closeOpenBrackets)
 */
function parseJson(input: string, finished = false): unknown | null {
  const repaired = repairJsonStrings(input);
  const candidates = [input, repaired];
  // before escapeStrayQuotes, which would read the escaped key as text
  const keyed = unescapeKeyQuotes(repaired);
  if (keyed !== null) {
    candidates.push(keyed);
    const closed = unescapeClosingQuote(keyed);
    if (closed !== null) candidates.push(closed);
  }
  candidates.push(escapeStrayQuotes(repaired));
  for (const source of [input, repaired]) {
    const unescaped = unescapeClosingQuote(source);
    if (unescaped !== null) candidates.push(unescaped);
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next repair
    }
  }
  for (const candidate of candidates) {
    const closed = closeOpenBrackets(candidate);
    if (closed === null || closed === candidate) continue;
    try {
      return JSON.parse(closed);
    } catch {
      // try the next repair
    }
  }
  for (const candidate of candidates) {
    const trimmed = dropTrailingClosers(candidate);
    if (trimmed === null) continue;
    try {
      return JSON.parse(trimmed);
    } catch {
      // try the next repair
    }
  }
  if (!finished) return null;
  // Not on the stray-quote guesses: escaping a closing quote leaves a
  // string open, and closing it made `{"path": "C:/a.txt",` a path ending
  // in `",`
  for (const candidate of [input, repaired]) {
    const closed = closeOpenBrackets(candidate.trimEnd(), {
      closeString: true,
    });
    if (closed === null) continue;
    try {
      return JSON.parse(closed);
    } catch {
      // try the next repair
    }
  }
  return null;
}

function parseArguments(
  value: unknown,
  finished = false
): {
  args: Record<string, unknown>;
  error?: string;
} {
  if (value === undefined || value === null) {
    return { args: {} };
  }

  if (isRecord(value) && !Array.isArray(value)) {
    return { args: value };
  }

  if (typeof value === "string") {
    if (value.trim() === "") {
      return { args: {} };
    }
    const parsed = parseJson(value, finished);
    if (isRecord(parsed) && !Array.isArray(parsed)) {
      return { args: parsed };
    }
    return {
      args: {},
      error: "The tool call arguments were not valid JSON.",
    };
  }

  return {
    args: {},
    error: "The tool call arguments must be a JSON object.",
  };
}

function normalizeToolNameAndServer(name: string): {
  serverName: string;
  tool: string;
} {
  const trimmedName = name.trim();
  if (!trimmedName) {
    return { serverName: "filesystem", tool: "" };
  }

  // A connector's tool (src/config/connectors): the full name stays the
  // tool's, as the model was offered it and the policy knows it
  const connector = splitConnectorTool(trimmedName);
  if (connector) {
    return {
      serverName: connectorServerName(connector.id),
      tool: trimmedName,
    };
  }

  const dotIndex = trimmedName.indexOf(".");
  if (dotIndex > 0 && dotIndex < trimmedName.length - 1) {
    return {
      serverName: trimmedName.slice(0, dotIndex),
      tool: trimmedName.slice(dotIndex + 1),
    };
  }

  return {
    serverName: "filesystem",
    tool: trimmedName,
  };
}

function normalizeFilesystemPath(pathValue: string): string {
  const normalized = pathValue.replace(/\//g, "\\");

  const publicDesktopMatch = normalized.match(
    /^C:\\Users\\Public\\Desktop(\\.*)?$/i
  );
  if (publicDesktopMatch) {
    return `~\\Desktop${publicDesktopMatch[1] ?? ""}`;
  }

  const publicDocumentsMatch = normalized.match(
    /^C:\\Users\\Public\\Documents(\\.*)?$/i
  );
  if (publicDocumentsMatch) {
    return `~\\Documents${publicDocumentsMatch[1] ?? ""}`;
  }

  return pathValue;
}

/** Key pairs models use for an edit, as [text to find, replacement] */
const EDIT_KEY_ALIASES: Array<[string, string]> = [
  ["replace", "with"],
  ["search", "replace"],
  ["find", "replace"],
  ["old", "new"],
  ["old_text", "new_text"],
  ["oldString", "newString"],
  ["old_string", "new_string"],
];

/**
 * Map an edit written with made-up keys onto edit_file's oldText/newText.
 *
 * Qwen3-Coder wrote {"replace": old, "with": new} every time; the server
 * rejected it, and the model fell back to rewriting the whole file with
 * write_file (index.html and styles.css, 2026-09-24). An edit that already
 * has oldText or newText, or matches no known pair, is left as it is.
 */
function normalizeEdit(edit: unknown): unknown {
  if (!isRecord(edit) || "oldText" in edit || "newText" in edit) return edit;
  for (const [from, to] of EDIT_KEY_ALIASES) {
    if (typeof edit[from] === "string" && typeof edit[to] === "string") {
      const { [from]: oldText, [to]: newText, ...rest } = edit;
      return { ...rest, oldText, newText };
    }
  }
  return edit;
}

/**
 * One edit with its oldText or newText outside it, beside `edits`: Bonsai
 * 27B wrote `"edits":[{"oldText":"## Resources"}],"newText":"..."` and the
 * tool refused it (2026-10-28). The text goes back into the edit.
 */
function hoistedEditText(args: Record<string, unknown>): void {
  const edits = args.edits as unknown[];
  const [only] = edits;
  if (edits.length !== 1 || !isRecord(only)) return;
  for (const key of ["oldText", "newText"]) {
    if (typeof args[key] === "string" && only[key] === undefined) {
      only[key] = args[key];
      delete args[key];
    }
  }
}

function normalizeFilesystemArguments(
  serverName: string,
  args: Record<string, unknown>,
  tool?: string
): Record<string, unknown> {
  if (serverName !== "filesystem") {
    return args;
  }

  const normalizedArgs = { ...args };
  if (typeof normalizedArgs.path === "string") {
    normalizedArgs.path = normalizeFilesystemPath(normalizedArgs.path);
  }
  if (tool === "edit_file" && Array.isArray(normalizedArgs.edits)) {
    normalizedArgs.edits = normalizedArgs.edits.map(normalizeEdit);
    hoistedEditText(normalizedArgs);
  }

  return normalizedArgs;
}

function parseXmlAttributes(input: string): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  const attrRegex = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null = null;

  while ((match = attrRegex.exec(input)) !== null) {
    const key = match[1];
    if (!key) {
      continue;
    }
    const value = match[2] ?? match[3] ?? "";
    attributes[key] = value;
  }

  return attributes;
}

function parseOpenAIToolCall(item: ToolCallJsonObject): ToolCallRequest | null {
  const name = item.function?.name ?? item.name;
  if (!name || typeof name !== "string") {
    return null;
  }

  const { args, error } = parseArguments(
    item.function?.arguments ?? item.arguments
  );
  const { serverName, tool } = normalizeToolNameAndServer(name);
  if (!tool) {
    return null;
  }

  const normalizedArgs = normalizeFilesystemArguments(serverName, args, tool);

  return {
    serverName,
    tool,
    arguments: normalizedArgs,
    callId: item.id,
    format: "openai",
    ...(error ? { argumentsError: error } : {}),
  };
}

/**
 * Whether a JSON object is shaped like a tool call rather than ordinary data.
 *
 * Models routinely quote JSON in their answers (a config file, package.json).
 * Treating every object with a "name" key as a call ran a phantom tool named
 * after the data, e.g. `orchid` from `{"name": "orchid", "port": 48213}`.
 * Outside an explicit tool_calls array, a call must be wrapped in `function`
 * or carry `arguments` next to `name`.
 */
function isCallShaped(item: ToolCallJsonObject, inToolCalls: boolean): boolean {
  if (isRecord(item.function)) return true;
  return inToolCalls || "arguments" in item;
}

function extractOpenAIToolCallsFromPayload(
  payload: unknown,
  inToolCalls = false
): ToolCallRequest[] {
  if (Array.isArray(payload)) {
    return payload
      .map((item) =>
        isRecord(item) && isCallShaped(item, inToolCalls)
          ? parseOpenAIToolCall(item)
          : null
      )
      .filter((toolCall): toolCall is ToolCallRequest => toolCall !== null);
  }

  if (!isRecord(payload)) {
    return [];
  }

  const toolCalls = payload.tool_calls;
  if (Array.isArray(toolCalls)) {
    return extractOpenAIToolCallsFromPayload(toolCalls, true);
  }

  if (!isCallShaped(payload, false)) {
    return [];
  }
  const parsed = parseOpenAIToolCall(payload);
  return parsed ? [parsed] : [];
}

function extractOpenAIToolCalls(content: string): ToolCallRequest[] {
  const toolCalls: ToolCallRequest[] = [];
  const candidates: string[] = [];

  const jsonCodeBlockRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let jsonBlockMatch: RegExpExecArray | null = null;

  while ((jsonBlockMatch = jsonCodeBlockRegex.exec(content)) !== null) {
    const jsonBlock = jsonBlockMatch[1]?.trim();
    if (jsonBlock) {
      candidates.push(jsonBlock);
    }
  }

  const trimmedContent = content.trim();
  if (trimmedContent.startsWith("{") || trimmedContent.startsWith("[")) {
    candidates.push(trimmedContent);
  }

  // JSON in a <function_calls> element: Qwen3.8 IQ1_M with thinking off
  // wrote a write_file this way instead of its own format (2026-11-05)
  for (const [, inner] of content.matchAll(
    /<function_calls>\s*([\s\S]*?)\s*(?:<\/function_calls>|$)/g
  )) {
    if (inner) candidates.push(inner);
  }

  for (const candidate of candidates) {
    const parsedCandidate = parseJson(candidate);
    if (parsedCandidate === null) {
      continue;
    }

    const parsedToolCalls = extractOpenAIToolCallsFromPayload(parsedCandidate);
    if (parsedToolCalls.length > 0) {
      toolCalls.push(...parsedToolCalls);
    }
  }

  return toolCalls;
}

/**
 * Put back a missing <tool_call> opener.
 *
 * Models routinely emit the call body and the closing tag without the opener,
 * especially after a few turns of conversation. The strict regex then matches
 * nothing, so the call silently never runs and the user sees raw XML sitting
 * in the chat with no effect. Repairing the markup here keeps that variance
 * out of the rest of the pipeline.
 */
/**
 * Wrap call bodies that have no <tool_call> tags at all.
 *
 * Qwen2.5 sometimes writes the body alone inside a ```markdown fence
 * (agent benchmark, 2026-09-22). Only the full body shape is matched - a
 * <tool> element followed by a closed <arguments> element, optionally
 * preceded by <server> - so prose that mentions a tag is left alone.
 */
const BARE_CALL_BODY =
  /(?:<server>[^<]*<\/server>\s*)?<tool>[^<]+<\/tool>\s*<arguments>[\s\S]*?<\/arguments>/g;

function wrapBareCallBodies(text: string): string {
  if (text.includes("<tool_call>")) return text;
  return text.replace(
    BARE_CALL_BODY,
    (body) => `<tool_call>\n${body}\n</tool_call>`
  );
}

/**
 * A reply that stops right after a whole call body, without `</tool_call>`
 * (a reviewer on Bonsai 27B did, 2026-10-21), never ran its call. Close it
 * when the tool and its arguments are both complete; a call cut off inside
 * its arguments is left to `cutOffToolCall`.
 */
const UNCLOSED_CALL =
  /<tool_call>(?:(?!<tool_call>)[\s\S])*?<tool>[^<]+<\/tool>\s*<arguments>[\s\S]*?<\/arguments>\s*$/;

function closeUnfinishedCall(text: string): string {
  return UNCLOSED_CALL.test(text) ? `${text.trimEnd()}\n</tool_call>` : text;
}

/**
 * `</tool>` for `</tool_call>` right after the arguments: Bonsai 27B closed
 * a write_file this way (2026-10-28), and it was taken for a reply cut off
 * at the length limit, 241 tokens in
 */
const TOOL_FOR_TOOL_CALL = /(<\/arguments>\s*)<\/tool>(?!_)/g;

/**
 * Rewrite the call markup a model writes in its own dialect into the one
 * SHIELD reads, so running, showing and previewing a call all see a single
 * shape. On top of DeepSeek's DSML (dsml.ts), a hosted model wrote these
 * variants in one session (deepseek-v4.1-flash-1017, 2026-10-29):
 *
 *   <tool_call name="write_file">      - the tool as an attribute on the
 *     <arguments>{...}                   opener, with no <server>/<tool>
 *                                        elements. The call parsed to
 *                                        nothing, so its whole JSON body was
 *                                        shown to the user as text.
 *   <tool>run_command</arguments>      - </arguments> (or </tool_call>)
 *     <arguments>{...}</arguments>       written where </tool> belongs. The
 *                                        call closed before its arguments,
 *                                        which were then discarded.
 */
export function normaliseCallMarkup(content: string): string {
  return (
    normaliseDsml(content)
      .replace(/(<tool>[^<\n]+)<\/arguments>(\s*<arguments>)/g, "$1</tool>$2")
      .replace(/(<tool>[^<\n]+)<\/tool_call>(\s*<arguments>)/g, "$1</tool>$2")
      // The <tool> tags left out altogether, leaving the bare name before the
      // closer: `<server>terminal</server>\n<run_command</tool_call>` then the
      // arguments. The name is read as the tool.
      .replace(
        /(<tool_call>\s*(?:<server>[^<]*<\/server>\s*)?)<([A-Za-z_][\w.-]*)<\/tool_call>(\s*<arguments>)/g,
        "$1<tool>$2</tool>$3"
      )
      .replace(
        /<tool_call\s+name\s*=\s*"([^"]+)"\s*>/g,
        (_whole, name: string) => {
          const { server, tool } = splitToolCallName(name.trim());
          return tool
            ? `<tool_call>\n<server>${server}</server>\n<tool>${tool}</tool>\n`
            : "<tool_call>";
        }
      )
  );
}

export function repairToolCallMarkup(content: string): string {
  const CLOSE = "</tool_call>";
  const OPEN = "<tool_call>";

  let output = "";
  // The model's own dialects first, so one canonical shape is repaired
  let rest = normaliseCallMarkup(content).replace(
    TOOL_FOR_TOOL_CALL,
    `$1${CLOSE}`
  );

  for (;;) {
    const closeIndex = rest.indexOf(CLOSE);
    if (closeIndex === -1) {
      output += closeUnfinishedCall(wrapBareCallBodies(rest));
      break;
    }

    const segment = rest.slice(0, closeIndex);
    rest = rest.slice(closeIndex + CLOSE.length);

    if (segment.includes(OPEN)) {
      // Already well formed
      output += segment + CLOSE;
      continue;
    }

    // The body sits immediately before the closing tag, and starts at
    // <server> when there is one - <tool> comes after it, so picking the
    // later index would cut the server name off the front of the call.
    const serverIndex = segment.lastIndexOf("<server>");
    const toolIndex = segment.lastIndexOf("<tool>");
    const bodyStart = serverIndex !== -1 ? serverIndex : toolIndex;

    if (bodyStart === -1) {
      // A stray closing tag with no body - drop the tag, keep the text
      output += segment;
      continue;
    }

    output +=
      segment.slice(0, bodyStart) + OPEN + segment.slice(bodyStart) + CLOSE;
  }

  return output;
}

/**
 * Parse an <arguments> body that holds nested elements instead of JSON:
 *
 *   <arguments>
 *     <path>C:\Users\me\Desktop</path>
 *   </arguments>
 *
 * Returns null when the body has no child elements, so the caller can fall
 * back to JSON parsing.
 */
function parseXmlArgumentElements(
  body: string
): Record<string, unknown> | null {
  const elementRegex = /<([a-zA-Z_][\w-]*)>([\s\S]*?)<\/\1>/g;
  const args: Record<string, unknown> = {};
  let found = false;
  let match: RegExpExecArray | null = null;

  while ((match = elementRegex.exec(body)) !== null) {
    const key = match[1];
    if (!key) continue;
    args[key] = (match[2] ?? "").trim();
    found = true;
  }

  return found ? args : null;
}

/**
 * The Qwen3-Coder call body: <function=NAME> with <parameter=KEY>VALUE
 * </parameter> elements. Bonsai 2 27B (Qwen 3.5's architecture) falls back
 * on it now and then instead of SHIELD's format (2026-10-29). A value that
 * is a JSON array or object (edit_file's edits) is parsed; anything else is
 * kept as text, less the line break the format puts around it. Null when
 * the body is not this format.
 */
function qwenCoderCall(body: string): ToolCallRequest | null {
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

/**
 * Just past the JSON object that starts at `start` (after any whitespace),
 * read with its strings and escapes: the end of `text` when it is not
 * closed, null when what starts there is not an object
 */
function jsonEnd(text: string, start: number): number | null {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return i + 1;
    } else if (depth === 0 && !/\s/.test(c!)) return null;
  }
  return depth > 0 ? text.length : null;
}

function extractXmlToolCalls(rawContent: string): ToolCallRequest[] {
  const toolCalls: ToolCallRequest[] = [];
  const content = repairToolCallMarkup(unswallowQwenCalls(rawContent));

  const toolCallRegex = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  let match: RegExpExecArray | null = null;

  while ((match = toolCallRegex.exec(content)) !== null) {
    try {
      const toolCallContent = match[1]?.trim();
      if (!toolCallContent) continue;

      // The last <server> before the tool: Bonsai wrote "agents", then
      // "terminal", and the first one sent run_command to the wrong server
      const serverMatch = toolCallContent.match(
        /^[\s\S]*<server>(.*?)<\/server>/
      );
      // Models use <tool> or <name> interchangeably, and <name> may carry a
      // dotted "server.tool" rather than a separate <server> element.
      const toolMatch =
        toolCallContent.match(/<tool>(.*?)<\/tool>/) ??
        toolCallContent.match(/<name>(.*?)<\/name>/);
      // The closing </arguments> is often left out, with the JSON running
      // straight into </tool_call>. Requiring it silently produced `{}`.
      const argsMatch = toolCallContent.match(
        /<arguments>([\s\S]*?)(?:<\/arguments>|$)/
      );

      if (toolMatch?.[1]) {
        const rawName = toolMatch[1].trim();
        const named = normalizeToolNameAndServer(rawName);
        const serverName = serverMatch?.[1]?.trim() || named.serverName;
        const tool = named.tool;

        let args: Record<string, unknown> = {};
        let argumentsError: string | undefined;
        if (argsMatch?.[1]) {
          const body = argsMatch[1].trim();
          // A JSON body is JSON even when a value holds markup: the HTML in
          // a write_file content string was read as <head>/<body> arguments
          // and the path was lost. Nested elements only otherwise.
          const elements = body.startsWith("{")
            ? null
            : parseXmlArgumentElements(body);
          if (elements) {
            args = elements;
          } else {
            // A whole <tool_call> block: the model ended these arguments
            // (a reply cut off inside them is closed only once
            // </arguments> is written, repairToolCallMarkup)
            ({ args, error: argumentsError } = parseArguments(body, true));
          }
        }

        if (tool) {
          args = normalizeFilesystemArguments(serverName, args, tool);

          toolCalls.push({
            serverName,
            tool,
            arguments: args,
            format: "xml",
            ...(argumentsError ? { argumentsError } : {}),
          });
          continue;
        }
      }

      const qwenCall = qwenCoderCall(toolCallContent);
      if (qwenCall) {
        toolCalls.push({
          ...qwenCall,
          arguments: normalizeFilesystemArguments(
            qwenCall.serverName,
            qwenCall.arguments,
            qwenCall.tool
          ),
        });
        continue;
      }

      const shorthandMatch = toolCallContent.match(
        /^<([a-zA-Z_][\w-]*)([^>]*)>([\s\S]*?)<\/\1>$/
      );

      if (shorthandMatch) {
        const toolMatchValue = shorthandMatch[1];
        if (!toolMatchValue) {
          continue;
        }

        const tool = toolMatchValue.trim();
        const rawAttributes = shorthandMatch[2] ?? "";
        const body = shorthandMatch[3] ?? "";

        const args = parseXmlAttributes(rawAttributes);
        if (tool === "write_file") {
          args.content = body;
        }

        const normalizedArgs = normalizeFilesystemArguments(
          "filesystem",
          args,
          tool
        );

        toolCalls.push({
          serverName: "filesystem",
          tool,
          arguments: normalizedArgs,
          format: "xml",
        });
      }
    } catch (error) {
      console.error("[MCPToolHandler] Error parsing XML tool call:", error);
    }
  }

  return toolCalls;
}

function deduplicateToolCalls(toolCalls: ToolCallRequest[]): ToolCallRequest[] {
  const seen = new Set<string>();

  return toolCalls.filter((toolCall) => {
    const key = `${toolCall.serverName}:${toolCall.tool}:${JSON.stringify(toolCall.arguments)}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function extractToolCalls(
  content: string,
  options: ExtractToolCallOptions = {}
): ToolCallRequest[] {
  // A reply that mixes native Gemma markers with XML must not run its XML
  // calls while leaving the native request unhandled.
  if (hasUnsupportedNativeToolCall(content)) return [];
  // No logging here: the UI calls this while rendering, i.e. on every
  // streamed token. processMCPToolCalls logs the calls it actually runs.
  const enableOpenAIToolCalls = options.enableOpenAIToolCalls ?? true;
  const enableXmlToolCalls = options.enableXmlToolCalls ?? true;

  const openAIToolCalls = enableOpenAIToolCalls
    ? extractOpenAIToolCalls(content)
    : [];
  const xmlToolCalls = enableXmlToolCalls ? extractXmlToolCalls(content) : [];
  // A hosted model's bash call is run_command to the rest of SHIELD
  // (config/bashTool.ts)
  return deduplicateToolCalls([...openAIToolCalls, ...xmlToolCalls]).map(
    fromBashCall
  );
}

/**
 * Remove tool call markup from text destined for the UI.
 *
 * The raw content still has to reach `extractToolCalls`, so this is applied
 * only when rendering. Without it the user sees the XML the model emitted,
 * which is machine plumbing, not conversation.
 *
 * Tolerates a missing opening tag: models sometimes emit the body and the
 * closing tag without the opener, and leaving that half-call on screen looks
 * like a bug even though the call itself never ran.
 */
export function stripToolCallMarkup(content: string): string {
  if (hasUnsupportedNativeToolCall(content)) {
    return UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE;
  }
  return (
    // Each model's markup becomes a call first, and whatever tag is left
    // (a call that never finished) is not shown either
    withoutDsmlTags(normaliseCallMarkup(content))
      // Well-formed calls, with or without attributes on the opener
      .replace(/<tool_call[^>]*>[\s\S]*?<\/tool_call>/g, "")
      // Opener with no closer (truncated generation)
      .replace(/<tool_call[^>]*>[\s\S]*$/g, "")
      // Body and closer with no opener
      .replace(/<server>[\s\S]*?<\/tool_call>/g, "")
      // Body with neither tag - the parser runs these (wrapBareCallBodies)
      .replace(BARE_CALL_BODY, "")
      // OpenAI-style call emitted in a fenced block
      .replace(/```(?:json)?\s*\{\s*"tool_calls"[\s\S]*?```/g, "")
      // A code fence the call was written in, now empty
      .replace(/```[a-z]*\s*```/gi, "")
      // A stray closer the model appends after its calls (some write one
      // more </tool_call> at the end of every reply)
      .replace(/\s*<\/?tool_call[^>]*>/g, "")
      // DeepSeek's closers without their DSML marker, left after a call it
      // wrote half in SHIELD's form: "...look at what exists. </invoke>"
      // (deepseek-v4.1-flash, 2026-11-15)
      .replace(/\s*<\/(?:invoke|parameter|function_calls)>/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

/** Where a tool call that is still being written starts */
const CALL_START =
  /<tool_call|<server>|<tool>|<name>|<\s*[｜|]+\s*DSML|```json\s*\{\s*"tool_calls"/;

/** Completed JSON calls are not unfinished calls, even without an XML closer. */
function withoutCompleteOpenAICalls(content: string): string {
  return content.replace(
    /```(?:json)?\s*([\s\S]*?)```/gi,
    (block: string, payload: string) =>
      extractOpenAIToolCallsFromPayload(parseJson(payload)).length > 0
        ? ""
        : block
  );
}

/**
 * What to show while a reply is still streaming.
 *
 * stripToolCallMarkup only recognises a call once its tags are complete, so
 * mid-generation the user saw raw `<tool_ca…` or `<server>filesystem…` text
 * that then vanished into a tool row. Everything from the start of an
 * unfinished call is held back instead, and `pendingTool` says a call is
 * coming (its name once written, "" before that, null when there is none).
 */
export function streamingToolCallPreview(content: string): {
  text: string;
  pendingTool: string | null;
  /** The call's path once written, so the UI can say "Writing app.js" */
  pendingTarget?: string;
} {
  if (hasUnsupportedNativeToolCall(content)) {
    return { text: UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE, pendingTool: null };
  }
  // Native calls arrive as complete JSON envelopes. Exclude only parsed
  // blocks, so a later incomplete JSON or XML request remains visible here.
  content = withoutCompleteOpenAICalls(content);
  // A finished call in a model's own markup is a call; one still being
  // written is held back like any other unfinished call (CALL_START)
  content = normaliseCallMarkup(content);

  const CLOSE = "</tool_call>";
  const lastClose = content.lastIndexOf(CLOSE);
  const searchFrom = lastClose === -1 ? 0 : lastClose + CLOSE.length;
  const relative = content.slice(searchFrom).search(CALL_START);

  if (relative === -1) {
    return {
      // A tag still being typed at the very end, e.g. "<tool_ca"
      text: stripToolCallMarkup(content)
        .replace(/<\|tool[\w|]*$/i, "")
        .replace(/<[a-z_]*$/i, "")
        .trimEnd(),
      pendingTool: null,
    };
  }

  const start = searchFrom + relative;
  const unfinished = content.slice(start);
  const name =
    unfinished.match(/<(?:tool|name)>([^<]+)<\//)?.[1]?.trim() ??
    unfinished.match(/invoke\s+name\s*=\s*"([^"]+)"/)?.[1] ??
    unfinished.match(/<tool_call\s+name\s*=\s*"([^"]+)"/)?.[1] ??
    unfinished.match(/"name"\s*:\s*"([^"]+)"/)?.[1] ??
    unfinished.match(/<function="?([\w.-]+)"?>/)?.[1] ??
    "";

  // A value holding markup is not a path: the Team panel once read
  // "Reading tool> <arguments>{…" (2026-10-24)
  const target = (
    unfinished.match(/"(?:path|source)"\s*:\s*"([^"]+)"/)?.[1] ??
    unfinished.match(
      /parameter\s+name\s*=\s*"(?:path|source)"[^>]*>([^<]+)/
    )?.[1]
  )?.match(/^[^<>{}]+$/)?.[0];

  return {
    text: stripToolCallMarkup(content.slice(0, start))
      .replace(/```[a-z]*\s*$/i, "") // fence opened for the call
      .trimEnd(),
    pendingTool: name.includes(".") ? name.split(".").pop()! : name,
    ...(target ? { pendingTarget: target } : {}),
  };
}

const CLOSING_TAG = "</tool_call>";

function isJsonObject(text: string): boolean {
  const json = text.trim();
  if (!json.startsWith("{") || !json.endsWith("}")) return false;
  try {
    const parsed: unknown = JSON.parse(json);
    return !!parsed && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * A finished reply whose last call ends right after its arguments' JSON,
 * with no `</arguments>` or `</tool_call>`: the call is closed. Ornith 1.5
 * 9B (a Qwen3.5 fine-tune) stopped after the JSON three times in a row
 * while writing a file; the call was whole but read as cut off at the
 * length limit, at 723 of its tokens, and the task failed (2026-11-13).
 * Only JSON that parses as a whole object counts, so a reply that really
 * stopped mid-arguments is still a cut-off call.
 *
 * The same when the reply stopped inside or right after the closing tags:
 * `...}</arguments>\n</tool` (a hosted model through Experiential, 2026-11-16,
 * an update_plan whole but for `_call>`, read as cut off at the length limit).
 */
export function closeFinishedCall(content: string): string {
  const open = content.lastIndexOf("<arguments>");
  if (open === -1 || content.lastIndexOf("<tool_call>") > open) return content;
  const body = content.slice(open + "<arguments>".length);

  const end = body.indexOf("</arguments>");
  if (end !== -1) {
    // Whole arguments, then nothing or the start of `</tool_call>`: close it
    const rest = body.slice(end + "</arguments>".length).trim();
    if (
      rest !== CLOSING_TAG &&
      CLOSING_TAG.startsWith(rest) &&
      isJsonObject(body.slice(0, end))
    ) {
      const through = open + "<arguments>".length + end + "</arguments>".length;
      return `${content.slice(0, through)}\n${CLOSING_TAG}`;
    }
    return content;
  }
  if (body.includes(CLOSING_TAG)) return content;
  if (!isJsonObject(body)) return content;
  return `${content.trimEnd()}</arguments>\n${CLOSING_TAG}`;
}

/**
 * A stand-in for a call the reply stopped in the middle of, or null.
 *
 * A reply that reaches its token limit while writing a file ends inside the
 * call's arguments. No complete call can be parsed from it, so the turn just
 * ended: "Now let's enhance app.js:" and nothing happened (Qwen3-Coder,
 * edit_file carrying the whole file, 3328/3328 tokens, 2026-09-24). The
 * stand-in never runs; it carries an error telling the model what happened.
 *
 * Only a call that reached its arguments counts, so prose that merely
 * mentions a tag is not mistaken for one.
 */
export function cutOffToolCall(content: string): ToolCallRequest | null {
  if (hasUnsupportedNativeToolCall(content)) return null;
  content = withoutCompleteOpenAICalls(
    content.replace(TOOL_FOR_TOOL_CALL, "$1</tool_call>")
  );
  const { pendingTool } = streamingToolCallPreview(content);
  if (pendingTool === null) return null;

  const CLOSE = "</tool_call>";
  const lastClose = content.lastIndexOf(CLOSE);
  const tail = content.slice(lastClose === -1 ? 0 : lastClose + CLOSE.length);
  // `<function=write_file>{"path": ...` too: MiMo V2.6 9B's calls (2026-11-13)
  if (
    !/<arguments>|"arguments"\s*:|parameter\s+name\s*=|<function="?[\w.-]+"?>\s*\{/.test(
      tail
    )
  ) {
    return null;
  }

  const tool = pendingTool || "tool";
  // Bonsai 27B writing a checklist went "- [ ] Trash bags" until the loop
  // guard stopped it; ended like Stop, the turn showed nothing (2026-10-27)
  if (stoppedForLooping(content)) {
    return {
      serverName: "filesystem",
      tool,
      arguments: {},
      format: "xml",
      argumentsError: `${CUT_OFF_ERROR_PREFIX}: partway through the ${tool} arguments your reply began repeating the same lines over and over, so SHIELD stopped it. It was not run and nothing changed. Do it in smaller steps (write_file with the first section, then edit_file to add each next section), and list each item once.`,
    };
  }
  return {
    serverName: "filesystem",
    tool,
    arguments: {},
    format: "xml",
    argumentsError: `${CUT_OFF_ERROR_PREFIX}: your reply reached its length limit partway through the ${tool} arguments, so it was not run and nothing changed. Do it in smaller steps: create a large file in parts (write_file with the first part, then edit_file to add each next part), and change existing files with edit_file using only the lines that change.`,
  };
}

/**
 * A finished call block nothing could be read from: `<server>filesystem
 * </tool>` with the name lost (Bonsai 27B, 2026-10-21), or a garbled
 * Qwen3-Coder body, `<web><parameter=web_search</parameter>...` (Bonsai 2
 * 27B, 2026-10-29). Nothing can run, and ending the turn on it - taken for
 * the answer - left the task undone. The stand-in tells the model what was
 * wrong so it can send the call again. Only asked when no call was read.
 */
export function unreadableToolCall(content: string): ToolCallRequest | null {
  if (hasUnsupportedNativeToolCall(content)) return null;
  const repaired = repairToolCallMarkup(content);
  const blocks = [...repaired.matchAll(/<tool_call>([\s\S]*?)<\/tool_call>/g)];
  const last = blocks[blocks.length - 1]?.[1];
  if (!last?.trim()) return null;
  if (/<tool>[^<]+<\/tool>|<name>[^<]+<\/name>/.test(last)) return null;
  return {
    serverName: "filesystem",
    tool: "tool",
    arguments: {},
    format: "xml",
    argumentsError: `${UNREADABLE_ERROR_PREFIX}: no tool name could be read from it (no <tool> element), so nothing ran. Send it again in full: <tool_call><server>NAME</server><tool>TOOL</tool><arguments>{...}</arguments></tool_call>, with the tool's name between <tool> and </tool>.`,
  };
}
