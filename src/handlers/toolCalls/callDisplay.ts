/** What the chat shows of a reply: its text without the call markup */

import { withoutDsmlTags } from "../dsml";
import { BARE_CALL_BODY, normaliseCallMarkup } from "./callMarkup";
import { withoutCompleteOpenAICalls } from "./openAiCalls";
import {
  hasUnsupportedNativeToolCall,
  UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE,
} from "./types";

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
