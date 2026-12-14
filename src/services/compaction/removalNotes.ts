/** The notes SHIELD leaves where it removed something from the model's history */

/** A tool call or result shorter than this is left alone */
export const KEEP_BELOW = 400;

/** Argument strings longer than this are removed */
export const LONG_STRING = 200;

export const chars = (n: number) => `${n.toLocaleString("en-US")} characters`;

/**
 * What stands in for removed text. Never inside a call's arguments: an old
 * write_file rebuilt as {"content":"[2,450 characters, cleared to save
 * space]"} is an example of a write_file call, and Qwen3-Coder copied it -
 * it wrote that line into PLAN.md, and over a working script.js
 * (2026-09-28). The long values are dropped from the call instead.
 *
 * Nor in the model's own turns: a note right after each shortened call was
 * read as part of how its turns look. In a 23-step session Bonsai 2 began
 * writing the note itself, 43 times in 210 replies, often in place of the
 * call, and stopped doing any work for ten steps (2026-11-09). The note goes
 * at the head of the next message, the one that carries the results.
 */
export const REMOVED_MARK = "removed from your context to save space";

/**
 * True for text that is one of SHIELD's removal notes - this version's, or
 * the "[N characters, cleared to save space]" of saved histories - rather
 * than real content. A call carrying one is refused (mcpMessageHandler).
 */
export function isRemovalNote(text: string): boolean {
  return (
    text.includes(REMOVED_MARK) ||
    /\[[\d,]+ characters, cleared to save space\]/.test(text)
  );
}

/** A removal note in a reply's text: SHIELD's own in old histories, or one the model copied */
const NOTE_IN_REPLY =
  /\n*\[[^[\]]*removed from your context to save space[^[\]]*\]/g;

/**
 * The reply without removal notes in its text. One the model wrote itself
 * would teach it, from its own turns, to write more.
 */
export function stripRemovalNotes(text: string): string {
  return text.replace(NOTE_IN_REPLY, "");
}

/** For the message after a shortened reply */
export const movedNote = (removed: number, unfinished: number) =>
  [
    removed > 0
      ? `[SHIELD ${REMOVED_MARK}: ${chars(removed)} of long text (file content, edit text) from the tool calls in your message above. Those calls already ran; the text is gone from this history, not from the files. Read a file to see what it contains now.]`
      : "",
    unfinished > 0
      ? `[SHIELD ${REMOVED_MARK}: an unfinished tool call of ${chars(unfinished)} at the end of your message above. It never ran.]`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
