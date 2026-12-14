/** The memory index's tables and rows */

import type { MemoryHit } from "./memoryEntries.js";

export interface Db {
  run(sql: string, params: unknown[], cb: (err: Error | null) => void): void;
  all(
    sql: string,
    params: unknown[],
    cb: (err: Error | null, rows: unknown[]) => void
  ): void;
  close(cb: (err: Error | null) => void): void;
}

/** One indexed message in full, for open_memory */
export interface MemoryRecord {
  id: string;
  conversationId: string;
  messageIndex: number;
  role: MemoryHit["role"];
  tool?: string;
  title: string;
  kind: "chat" | "code";
  folder?: string;
  createdAt: number;
  text: string;
  /** The user's request this reply or result followed */
  request?: string;
  /**
   * SHIELD's record lines about the files this message mentions: what
   * became of the changes it talks about
   */
  record?: string[];
}

export interface SearchOptions {
  limit?: number;
  /** Leave out this conversation (the one being answered) */
  excludeConversation?: string;
  /** Only matches containing at least this many of the search terms */
  minMatched?: number;
  /** ...and at least this share of them (0-1), for long queries */
  minShare?: number;
  /** Most matches taken from one conversation */
  perConversation?: number;
}

export interface Row {
  entry_id: string;
  conversation_id: string;
  message_index: number;
  role: MemoryHit["role"];
  tool: string | null;
  title: string;
  kind: "chat" | "code";
  folder: string | null;
  project_id: string | null;
  created_at: number;
  snip: string;
  text: string;
  score: number;
}

export const SCHEMA = [
  "PRAGMA journal_mode = WAL",
  `CREATE VIRTUAL TABLE IF NOT EXISTS memory USING fts5(
    text, title,
    entry_id UNINDEXED, conversation_id UNINDEXED, message_index UNINDEXED,
    role UNINDEXED, tool UNINDEXED, kind UNINDEXED, folder UNINDEXED,
    project_id UNINDEXED, created_at UNINDEXED,
    tokenize = 'porter unicode61'
  )`,
  `CREATE TABLE IF NOT EXISTS indexed (
    conversation_id TEXT PRIMARY KEY,
    updated_at INTEGER NOT NULL
  )`,
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

/**
 * What the index holds and how. Raised when that changes (2: each code
 * session's record; 3: memory tools' own results left out; 4: each
 * session's plan), so the index is rebuilt once instead of keeping entries
 * made the old way until their conversation changes.
 */
export const INDEX_VERSION = "4";
