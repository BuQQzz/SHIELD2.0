/** The lines of SHIELD's record of the work, one per call */

// Relative, not "@/": the main process's memory index uses this module too
import type { Message } from "../../types/conversation";
import {
  type FileContents,
  type Paired,
  VERBS,
  body,
  failedEditOf,
  firstLine,
  isApplied,
  isFresh,
  isLedgerTool,
  pairedCalls,
  targetOf,
} from "./toolPairs";

/** Longest record sent; older entries are counted, not listed */
export const MAX_LEDGER_ENTRIES = 15;

const NOUNS: Record<string, string> = {
  write_file: "write of",
  edit_file: "edit of",
  append_file: "addition to",
  create_directory: "creating folder",
  move_file: "move of",
  delete_file: "delete of",
};

/** One line of the record for one call, or null when it adds nothing */
function describe(
  pair: Paired,
  workspace?: string,
  files?: FileContents
): string | null {
  const { tool, args, result } = pair;
  if (!isFresh(result)) return null;
  const info = result.toolResult!;
  const text = body(result.content);
  const target = targetOf(args, info.target, workspace);
  const isCommand = tool === "run_command";
  const subject = isCommand ? target : `${NOUNS[tool]} ${target}`;

  if (info.blocked) {
    return /^Plan mode/.test(text)
      ? `${subject} - planned only, not done`
      : `${subject} - refused in Read-only mode, not done`;
  }
  if (!info.success) {
    // The call was bounced before anything ran (a missing reason, arguments
    // that were not JSON); the model sends it again
    if (/^Not run: |The call was not run/.test(text)) return null;
    if (/User denied permission/.test(text)) {
      return `${subject} - declined by the user, not done`;
    }
    if (isCommand) return `${subject} - did not finish: ${firstLine(text)}`;
    const tried =
      tool === "edit_file" && Array.isArray(args.edits)
        ? (args.edits as { oldText?: unknown }[])
            .map((edit) =>
              typeof edit.oldText === "string"
                ? firstLine(edit.oldText, 60)
                : ""
            )
            .filter(Boolean)
        : [];
    const where = tried.length
      ? `; it tried to replace text starting "${tried[0]}"`
      : "";
    const edit = failedEditOf(pair);
    const applied = edit && files ? isApplied(edit, files) : undefined;
    if (applied === true) {
      return `${subject} FAILED at first (${firstLine(text)})${where} - but the file now has its new text`;
    }
    const checked =
      applied === false
        ? ". Checked just now: the file still does not have the new text, so this change is NOT in the file"
        : "";
    return `${subject} FAILED - nothing changed (${firstLine(text)})${where}${checked}`;
  }
  if (isCommand) {
    const run = text.match(/^Exit code (\S+) · /);
    const flagged = text.match(/\[Exit code 0, but (\d+) lines? of the output/);
    const exit = run ? `exit ${run[1]}` : "finished";
    return flagged
      ? `ran ${target} - ${exit}, but ${flagged[1]} line${flagged[1] === "1" ? "" : "s"} looked like failures`
      : `ran ${target} - ${exit}`;
  }
  return `${VERBS[tool]} ${target}`;
}

/**
 * The record's lines, oldest first: each change or command the model
 * made, paired with the result that followed it.
 */
export function ledgerEntries(
  messages: Message[],
  workspace?: string,
  files?: FileContents
): string[] {
  const lines: string[] = [];
  for (const pair of pairedCalls(messages)) {
    if (!isLedgerTool(pair.tool)) continue;
    const line = describe(pair, workspace, files);
    if (!line) continue;
    // "wrote a.md" three times in a row reads as one line
    const last = lines.at(-1);
    const repeat = last?.match(/^(.*) \((\d+) times\)$/);
    if (last === line) lines[lines.length - 1] = `${line} (2 times)`;
    else if (repeat?.[1] === line) {
      lines[lines.length - 1] = `${line} (${Number(repeat[2]) + 1} times)`;
    } else lines.push(line);
  }
  return lines;
}
