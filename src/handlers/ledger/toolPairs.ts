/** Each tool call in the chat paired with its result, and the edits that failed */

// Relative, not "@/": the main process's memory index uses this module too
import type { Message } from "../../types/conversation";
import { extractToolCalls, type ToolCallRequest } from "../toolCallParsing";
import { trashName } from "../../utils/platform";

export const VERBS: Record<string, string> = {
  write_file: "wrote",
  edit_file: "edited",
  append_file: "added to",
  create_directory: "created folder",
  move_file: "moved",
  delete_file: `moved to the ${trashName()}`,
};

export function isLedgerTool(tool: string): boolean {
  return tool in VERBS || tool === "run_command";
}

/** The payload inside a <tool_result> envelope */
export function body(content: string): string {
  const match = content.match(/<(result|error)>([\s\S]*?)<\/\1>/);
  return (match?.[2] ?? content).trim();
}

export const firstLine = (text: string, max = 100) => {
  const line =
    text
      .split("\n")
      .find((l) => l.trim())
      ?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};

/** A path as written, inside the project folder shown relative to it */
function shortPath(path: string, workspace?: string): string {
  if (!workspace) return path;
  const root = workspace.replace(/[\\/]+$/, "");
  const normalised = path.replace(/\//g, "\\");
  return normalised.toLowerCase().startsWith(`${root.toLowerCase()}\\`)
    ? normalised.slice(root.length + 1)
    : path;
}

export function targetOf(
  args: Record<string, unknown>,
  fallback: string | undefined,
  workspace?: string
): string {
  const text = (value: unknown) =>
    typeof value === "string" && value ? value : undefined;
  const command = text(args.command);
  if (command) {
    const line = command.trim().split("\n")[0]!;
    return `\`${line.length > 80 ? `${line.slice(0, 77)}...` : line}\``;
  }
  const source = text(args.source);
  const destination = text(args.destination);
  if (source && destination) {
    return `${shortPath(source, workspace)} to ${shortPath(destination, workspace)}`;
  }
  const path = text(args.path) ?? fallback;
  return path ? shortPath(path, workspace) : "";
}

/** A call the model made and the result that followed it */
export interface Paired {
  tool: string;
  args: Record<string, unknown>;
  result: Message;
}

/** Each tool result in the chat, with the call it answered when known */
export function pairedCalls(messages: Message[]): Paired[] {
  const pairs: Paired[] = [];
  messages.forEach((message, i) => {
    if (message.role !== "assistant") return;
    const results: Message[] = [];
    for (let j = i + 1; j < messages.length && messages[j]!.toolResult; j++) {
      results.push(messages[j]!);
    }
    if (results.length === 0) return;
    const calls: ToolCallRequest[] = extractToolCalls(message.content);
    results.forEach((result, k) => {
      const tool = result.toolResult!.tool;
      const call = calls[k]?.tool === tool ? calls[k] : undefined;
      pairs.push({ tool, args: call?.arguments ?? {}, result });
    });
  });
  return pairs;
}

/** A repeat answered from the turn's earlier result is not a new action */
export const isFresh = (result: Message) =>
  result.content.trimStart().startsWith("<tool_result");

/** Bounced before anything ran, or declined: nothing was attempted */
const notAttempted = (text: string) =>
  /^Not run: |The call was not run|User denied permission/.test(text);

/** An edit_file call that failed: where, and what it meant to change */
export interface FailedEdit {
  path: string;
  oldTexts: string[];
  newTexts: string[];
}

export function failedEditOf({
  tool,
  args,
  result,
}: Paired): FailedEdit | null {
  const info = result.toolResult!;
  if (tool !== "edit_file" || info.success || info.blocked) return null;
  if (!isFresh(result) || notAttempted(body(result.content))) return null;
  const path = typeof args.path === "string" ? args.path : info.target;
  if (!path) return null;
  const edits = Array.isArray(args.edits)
    ? (args.edits as { oldText?: unknown; newText?: unknown }[])
    : [];
  const texts = (key: "oldText" | "newText") =>
    edits
      .map((edit) => edit[key])
      .filter((value): value is string => typeof value === "string");
  return { path, oldTexts: texts("oldText"), newTexts: texts("newText") };
}

/** Every failed edit in the chat, each once */
export function failedEdits(messages: Message[]): FailedEdit[] {
  const seen = new Set<string>();
  const edits: FailedEdit[] = [];
  for (const pair of pairedCalls(messages)) {
    const edit = failedEditOf(pair);
    if (!edit) continue;
    const key = `${edit.path.toLowerCase()}\n${edit.newTexts.join("\n")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edits.push(edit);
  }
  return edits;
}

/**
 * True when `text`'s lines appear in `content` in a row, compared trimmed
 * and without blank lines - as the filesystem server's whitespace-tolerant
 * match would find them.
 */
export function containsLines(content: string, text: string): boolean {
  const lines = (s: string) =>
    s
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const want = lines(text);
  if (want.length === 0) return true;
  const have = lines(content);
  for (let i = 0; i + want.length <= have.length; i++) {
    if (want.every((line, j) => have[i + j] === line)) return true;
  }
  return false;
}

/** Files' current contents, by path as the model wrote it */
export type FileContents = Map<string, string>;

/**
 * Whether a failed edit's change is in its file now (made later by another
 * call), or undefined when the file was not read. A deletion - an empty
 * newText - counts as made when the old text is gone.
 */
export function isApplied(
  edit: FailedEdit,
  files: FileContents
): boolean | undefined {
  const content = files.get(edit.path);
  if (content === undefined) return undefined;
  const added = edit.newTexts.filter((text) => text.trim());
  if (added.length > 0) {
    return added.every((text) => containsLines(content, text));
  }
  return edit.oldTexts.every((text) => !containsLines(content, text));
}

/**
 * Reads the files of the chat's failed edits, so the record can say whether
 * each change is in the file now. Asked whether its failed GUID edit was
 * applied, Qwen3-Coder read set-radio.ps1, found the old GUID code its edit
 * had meant to replace, and answered "properly applied" (2026-09-28): a
 * model can read the file and still not see that its change is missing.
 */
export async function readFailedEditFiles(
  messages: Message[],
  readFile: (path: string) => Promise<string | null>
): Promise<FileContents> {
  const files: FileContents = new Map();
  for (const edit of failedEdits(messages)) {
    if (files.has(edit.path)) continue;
    const content = await readFile(edit.path).catch(() => null);
    if (content !== null) files.set(edit.path, content);
  }
  return files;
}
