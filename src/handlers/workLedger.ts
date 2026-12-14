/**
 * Work Ledger
 *
 * SHIELD's record of what the model changed and ran in a conversation -
 * every write, edit, move and delete, applied or not, and every command
 * with its exit code - taken from the tools' actual results. Code sessions
 * send it with the user's next message after new work.
 *
 * Why: the model's own replies are no record. Qwen3-Coder's edit of
 * set-radio.ps1's GUID section never matched, yet it told the user the fix
 * was applied, wrote it into FIXES.md, and repeated it in every summary for
 * the rest of the session (2026-09-27/28): the false claim sat in its
 * history as its own words. A record built from tool results contradicts
 * that every time it comes up, whether or not old turns were cleared.
 */

// Relative, not "@/": the main process's memory index uses this module too
import type { Message } from "../types/conversation";
import {
  type FileContents,
  failedEdits,
  firstLine,
  isApplied,
} from "./ledger/toolPairs";

import { MAX_LEDGER_ENTRIES, ledgerEntries } from "./ledger/ledgerEntries";

export {
  containsLines,
  failedEdits,
  isApplied,
  readFailedEditFiles,
} from "./ledger/toolPairs";
export type { FailedEdit, FileContents } from "./ledger/toolPairs";
export { MAX_LEDGER_ENTRIES, ledgerEntries } from "./ledger/ledgerEntries";

/** Says a change was made, fixed, applied or works */
const CLAIM =
  /\b(appl(y|ied|ies)|fix(ed|es)?|implemented|in place|resolved|works?|working|success(ful|fully)?|complete[d]?|done|updated|corrected)\b/i;

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * A note for the user under a reply that talks about a change which never
 * made it into the file: the reply names the file of an unapplied failed
 * edit and says something was applied, fixed or done. Whatever the model
 * concluded, the user sees what the record shows.
 */
export function recordNoteFor(
  answer: string,
  messages: Message[],
  files: FileContents
): string {
  if (!CLAIM.test(answer)) return "";
  const lowered = answer.toLowerCase();
  const missing = failedEdits(messages).filter(
    (edit) =>
      isApplied(edit, files) === false &&
      lowered.includes(baseName(edit.path).toLowerCase())
  );
  if (missing.length === 0) return "";
  // One line per file and edit, a repeat counted: as one sentence, three
  // tries at one edit with full paths ran to a paragraph nobody could read
  // (2026-10-29). Lines after the first are shown as a list (ChatMessage).
  const tries = new Map<string, number>();
  for (const edit of missing) {
    const from = edit.oldTexts[0] ? firstLine(edit.oldTexts[0], 60) : "";
    const line = `${baseName(edit.path)}${from ? `: replacing "${from}"` : ""}`;
    tries.set(line, (tries.get(line) ?? 0) + 1);
  }
  const lines = [...tries].map(
    ([line, count]) => `- ${line}${count > 1 ? ` (${count} tries)` : ""}`
  );
  const what = tries.size === 1 ? "This edit" : `These ${tries.size} edits`;
  return `SHIELD's record: ${what} failed, and the file still does not have the change, whatever the reply says.\n${lines.join("\n")}`;
}

/** Files the model wrote or edited in the conversation, as it named them */
export function modelWrittenFiles(messages: Message[]): string[] {
  const paths: string[] = [];
  for (const message of messages) {
    const info = message.toolResult;
    if (!info?.success || !info.target) continue;
    if (!["write_file", "edit_file", "append_file"].includes(info.tool)) {
      continue;
    }
    if (!message.content.trimStart().startsWith("<tool_result")) continue;
    paths.push(info.target);
  }
  return paths;
}

/** The note sent with the user's message, or "" when there is nothing */
export function ledgerNote(entries: string[]): string {
  if (entries.length === 0) return "";
  const dropped = Math.max(0, entries.length - MAX_LEDGER_ENTRIES);
  const listed = entries.slice(dropped).map((line) => `- ${line}`);
  if (dropped > 0) {
    listed.unshift(
      `- (${dropped} earlier entr${dropped === 1 ? "y" : "ies"} not listed)`
    );
  }
  return `[SHIELD's record of the changes and commands in this conversation, from the tools' actual results - not from your replies. Where an earlier reply of yours says otherwise, this record is right; if it matters, tell the user:\n${listed.join("\n")}]`;
}

/**
 * The record last sent to the model, per conversation, so an unchanged one
 * is not sent again with every message. Forgotten when the model's history
 * is rebuilt from the saved chat, which holds only what the user typed.
 */
const lastSent = new Map<string, string>();

/** The note to send now, or "" when the model already has this record */
export function takeLedgerNote(
  conversationId: string,
  messages: Message[],
  workspace?: string,
  files?: FileContents
): string {
  const note = ledgerNote(ledgerEntries(messages, workspace, files));
  if (!note || lastSent.get(conversationId) === note) return "";
  lastSent.set(conversationId, note);
  return note;
}

export function forgetLedgerSent(conversationId?: string): void {
  if (conversationId) lastSent.delete(conversationId);
  else lastSent.clear();
}
