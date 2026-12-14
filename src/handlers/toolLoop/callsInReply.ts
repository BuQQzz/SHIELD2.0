/** Reading the tool calls in a model's reply */

import { extractToolCalls, type ToolCallRequest } from "../mcpToolHandler";
import {
  COPIED_NOTE_ERROR_PREFIX,
  closeFinishedCall,
  cutOffToolCall,
  unreadableToolCall,
} from "../toolCallParsing";
import { isRemovalNote } from "../../services/historyCompaction";

/**
 * Complete calls, plus a stand-in for one the reply stopped in the middle
 * of, so a reply that hits the token limit mid-call does not end the turn
 */
export function callsInReply(
  text: string,
  enableHybridParser: boolean
): ToolCallRequest[] {
  text = closeFinishedCall(text);
  const calls = extractToolCalls(text, {
    enableOpenAIToolCalls: enableHybridParser,
    enableXmlToolCalls: true,
  });
  const cutOff = cutOffToolCall(text);
  if (cutOff) return [...calls, cutOff];
  const unreadable = calls.length === 0 ? unreadableToolCall(text) : null;
  if (unreadable) return [unreadable];
  // Old calls in the model's history are shortened to their path and a
  // removal note; Bonsai 27B wrote one of those as its next write_file,
  // with no content (2026-10-28). Never run a call that carries one. A
  // note in the reply's text is not refused: Bonsai 2 copied the note
  // into its prose before clean calls, and refusing those 33 calls left
  // it thinking SHIELD was broken (2026-11-09)
  // A write with no content next to a note is still the copy, though
  const noted = isRemovalNote(text);
  const lacksBulk = (call: ToolCallRequest) => {
    const args = (call.arguments ?? {}) as Record<string, unknown>;
    if (["write_file", "append_file"].includes(call.tool)) {
      return typeof args.content !== "string";
    }
    return call.tool === "edit_file" && !Array.isArray(args.edits);
  };
  return calls.map((call) =>
    isRemovalNote(JSON.stringify(call.arguments ?? {})) ||
    (noted && lacksBulk(call))
      ? {
          ...call,
          argumentsError: `${COPIED_NOTE_ERROR_PREFIX} ("[SHIELD removed from your context ...]"), so it was not run and nothing changed. That note only marks old calls in your history whose text was removed; it is not part of a call. Send ${call.tool} again with all of its arguments written out in full${call.tool === "write_file" ? " (path and the whole content)" : ""}.`,
        }
      : call
  );
}
