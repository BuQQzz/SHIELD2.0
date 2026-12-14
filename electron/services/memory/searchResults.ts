/** Memory search results as the model reads them */

import type { MemoryEntry } from "./memoryEntries.js";

export interface MemoryHit {
  id: string;
  conversationId: string;
  messageIndex: number;
  role: MemoryEntry["role"];
  tool?: string;
  title: string;
  kind: "chat" | "code";
  folder?: string;
  projectId?: string;
  createdAt: number;
  snippet: string;
  /** BM25: lower is better */
  score: number;
  /** Search terms the entry contains */
  matched: number;
}

const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const folderName = (folder?: string) =>
  folder
    ? (folder
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() ?? folder)
    : "";

function who(hit: MemoryHit): string {
  if (hit.role === "user") return "the user wrote";
  if (hit.role === "assistant") return "the reply";
  if (hit.role === "record") return "SHIELD's record of what was done";
  if (hit.role === "plan") return "the session's plan";
  return `${hit.tool ?? "tool"} result`;
}

/** At most this many not-done items named per conversation */
const MAX_NOT_DONE = 3;

/**
 * A warning under matches from sessions whose record shows changes that
 * were not made: a reply found in memory may describe exactly those.
 */
export function notDoneWarning(
  hits: { conversationId: string; title: string }[],
  notDone: Map<string, string[]>
): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const hit of hits) {
    const items = notDone.get(hit.conversationId);
    if (!items?.length || seen.has(hit.conversationId)) continue;
    seen.add(hit.conversationId);
    const more =
      items.length > MAX_NOT_DONE
        ? ` (and ${items.length - MAX_NOT_DONE} more)`
        : "";
    lines.push(
      `- In "${hit.title}", SHIELD's record shows these were NOT done: ${items.slice(0, MAX_NOT_DONE).join("; ")}${more}`
    );
  }
  return lines.length
    ? [
        "",
        "Careful - a reply above may describe a change that never happened:",
        ...lines,
      ]
    : [];
}

/** One line per match: where it is from, and the words around the match */
export function hitLine(hit: MemoryHit): string {
  const place = hit.kind === "code" ? "code session" : "chat";
  const folder = folderName(hit.folder);
  const snippet = hit.snippet.replace(/\s+/g, " ").trim();
  return `[${hit.id}] ${date(hit.createdAt)} · ${place} "${hit.title}"${folder ? ` (${folder})` : ""} · ${who(hit)}: ${snippet}`;
}

export function formatSearchResults(
  query: string,
  hits: MemoryHit[],
  notDone: Map<string, string[]> = new Map()
): string {
  if (hits.length === 0) {
    return `Nothing in memory matches "${query}". Try other words - a file name, an error, what the user called it.`;
  }
  return [
    `Memory matches for "${query}", best first:`,
    ...hits.map((hit, i) => `${i + 1}. ${hitLine(hit)}`),
    ...notDoneWarning(hits, notDone),
    "",
    "To read one in full, call open_memory with its id.",
  ].join("\n");
}
