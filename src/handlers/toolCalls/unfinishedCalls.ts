/** Calls the reply ended in the middle of, or that nothing can be read from */

import { stoppedForLooping } from "../../utils/loopGuard";
import { repairToolCallMarkup, TOOL_FOR_TOOL_CALL } from "./callMarkup";
import { streamingToolCallPreview } from "./callDisplay";
import { withoutCompleteOpenAICalls } from "./openAiCalls";
import {
  CUT_OFF_ERROR_PREFIX,
  hasUnsupportedNativeToolCall,
  UNREADABLE_ERROR_PREFIX,
  type ToolCallRequest,
} from "./types";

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
