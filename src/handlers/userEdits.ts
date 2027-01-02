import type { Message } from "../hooks/useLlama";

/**
 * What changed in the session's files between the model's last reply and the
 * user's next message, told with that message.
 *
 * "I tried to change the phone number myself and now the page is all messed
 * up": Bonsai 2.5 MTP found the new number in one place and the old one in
 * four, took the user's own edit for the mistake and put the old number back
 * (website test, 2026-12-30). Nothing in the files says which is newer.
 *
 * The copies are held in memory only, for the sessions used last: nothing is
 * written to disk, and after a restart there is nothing to compare with
 * until the next reply ends.
 */
const kept = new Map<string, Map<string, string>>();
const MAX_SESSIONS = 5;
const MAX_FILES = 30;
const MAX_CHARS = 200_000;

/** Changed places shown per file, and characters shown of each line */
const MAX_CHANGES = 8;
const MAX_LINE = 160;
const MAX_NOTED_FILES = 4;
/** Past this many line pairs, only where the file differs is said */
const MAX_PAIRS = 4_000_000;

const FILE_TOOLS = new Set([
  "write_file",
  "edit_file",
  "append_file",
  "read_text_file",
  "read_file",
]);

type ReadFile = (path: string) => Promise<string | null>;

/** The files the session's calls read or changed, last used first */
function filesUsed(messages: Message[]): string[] {
  const paths = new Set<string>();
  for (let i = messages.length - 1; i >= 0 && paths.size < MAX_FILES; i--) {
    const call = messages[i]!.toolResult;
    if (call?.success && call.target && FILE_TOOLS.has(call.tool)) {
      paths.add(call.target);
    }
  }
  return [...paths];
}

/** As a reply ends: the files as the model leaves them */
export async function keepFiles(
  conversationId: string,
  messages: Message[],
  readFile: ReadFile
): Promise<void> {
  const files = new Map<string, string>();
  for (const path of filesUsed(messages)) {
    const content = await readFile(path).catch(() => null);
    if (content !== null && content.length <= MAX_CHARS) {
      files.set(path, content);
    }
  }
  kept.delete(conversationId);
  kept.set(conversationId, files);
  while (kept.size > MAX_SESSIONS) kept.delete(kept.keys().next().value!);
}

const short = (line: string) => {
  const text = line.trim();
  return `\`${text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text}\``;
};

/** The places where two versions of a file differ, a line each */
export function lineChanges(before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const rows = endA - start;
  const cols = endB - start;
  if (rows * cols > MAX_PAIRS) {
    return [`lines ${start + 1} to ${endB} differ`];
  }
  // Longest common run of lines, from the end
  const width = cols + 1;
  const same = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      same[i * width + j] =
        a[start + i] === b[start + j]
          ? same[(i + 1) * width + j + 1]! + 1
          : Math.max(same[(i + 1) * width + j]!, same[i * width + j + 1]!);
    }
  }
  const changes: string[] = [];
  let i = 0;
  let j = 0;
  while (i < rows || j < cols) {
    if (i < rows && j < cols && a[start + i] === b[start + j]) {
      i++;
      j++;
      continue;
    }
    const gone: string[] = [];
    const added: string[] = [];
    const line = start + j + 1;
    while (
      (i < rows || j < cols) &&
      !(i < rows && j < cols && a[start + i] === b[start + j])
    ) {
      if (
        j >= cols ||
        (i < rows && same[(i + 1) * width + j]! >= same[i * width + j + 1]!)
      ) {
        gone.push(a[start + i++]!);
      } else added.push(b[start + j++]!);
    }
    for (let n = 0; n < Math.max(gone.length, added.length); n++) {
      const old = gone[n];
      const now = added[n];
      if ((old ?? "").trim() === (now ?? "").trim()) continue;
      const at = `line ${line + Math.min(n, added.length)}`;
      if (now === undefined) changes.push(`${at}: removed ${short(old!)}`);
      else if (old === undefined) changes.push(`${at}: added ${short(now)}`);
      else changes.push(`${at}: ${short(old)} is now ${short(now)}`);
    }
  }
  return changes;
}

/** With the user's next message: what changed since, or "" */
export async function userEditsNote(
  conversationId: string,
  readFile: ReadFile
): Promise<string> {
  const files = kept.get(conversationId);
  if (!files) return "";
  const parts: string[] = [];
  for (const [path, before] of files) {
    if (parts.length === MAX_NOTED_FILES) break;
    const after = await readFile(path).catch(() => null);
    // Gone or unreadable: the model's own next read says so
    if (after === null || after === before) continue;
    const changes = lineChanges(before, after);
    if (changes.length === 0) continue;
    const more = changes.length - MAX_CHANGES;
    parts.push(
      [
        `${path}:`,
        ...changes.slice(0, MAX_CHANGES).map((change) => `- ${change}`),
        ...(more > 0 ? [`- and ${more} more places`] : []),
      ].join("\n")
    );
  }
  if (parts.length === 0) return "";
  return `[SHIELD: changed since your last reply, not by you but most likely by the user:\n${parts.join("\n")}]`;
}
