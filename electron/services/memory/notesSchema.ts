/** The memory notes' table and rows, and adding a note to it */

import {
  isNoteKind,
  type MemoryNote,
  type NoteKind,
  type NoteScope,
  type NoteStatus,
} from "../../../src/config/memoryNotes.js";

export interface Db {
  run(sql: string, params: unknown[], cb: (err: Error | null) => void): void;
  all(
    sql: string,
    params: unknown[],
    cb: (err: Error | null, rows: unknown[]) => void
  ): void;
  close(cb: (err: Error | null) => void): void;
}

export const SCHEMA = [
  "PRAGMA journal_mode = WAL",
  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    anchors TEXT NOT NULL,
    source TEXT,
    created_at TEXT NOT NULL,
    confirmed_at TEXT NOT NULL,
    used_at TEXT,
    status TEXT NOT NULL,
    replaces TEXT,
    stale_reason TEXT
  )`,
  "CREATE INDEX IF NOT EXISTS notes_scope ON notes (scope, status)",
  `CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    text, note_id UNINDEXED, tokenize = 'porter unicode61'
  )`,
];

export interface Row {
  id: string;
  scope: string;
  kind: string;
  text: string;
  anchors: string;
  source: string | null;
  created_at: string;
  confirmed_at: string;
  used_at: string | null;
  status: string;
  replaces: string | null;
  stale_reason: string | null;
}

export function toNote(row: Row): MemoryNote {
  return {
    id: row.id,
    scope: row.scope as NoteScope,
    kind: (isNoteKind(row.kind) ? row.kind : "fact") as NoteKind,
    text: row.text,
    anchors: JSON.parse(row.anchors || "[]") as string[],
    ...(row.source ? { source: row.source } : {}),
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
    ...(row.used_at ? { usedAt: row.used_at } : {}),
    status: row.status as NoteStatus,
    ...(row.replaces ? { replaces: row.replaces } : {}),
    ...(row.status === "stale" && row.stale_reason
      ? { staleReason: row.stale_reason }
      : {}),
  };
}

export interface NewNote {
  scope: NoteScope;
  kind: NoteKind;
  text: string;
  source?: string;
  replaces?: string;
}

export type NoteResult =
  { ok: true; note: MemoryNote } | { ok: false; reason: string };

/**
 * Adds `note` and its search entry in one transaction, and trashes the
 * note it replaces
 */
export async function insertNote(
  run: (sql: string, params?: unknown[]) => Promise<void>,
  note: MemoryNote,
  input: NewNote,
  at: string
): Promise<void> {
  await run("BEGIN");
  try {
    await run(
      `INSERT INTO notes (id, scope, kind, text, anchors, source, created_at, confirmed_at, used_at, status, replaces)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'active', ?)`,
      [
        note.id,
        note.scope,
        note.kind,
        note.text,
        JSON.stringify(note.anchors),
        note.source ?? null,
        at,
        at,
        note.replaces ?? null,
      ]
    );
    await run("INSERT INTO notes_fts (text, note_id) VALUES (?, ?)", [
      note.text,
      note.id,
    ]);
    if (input.replaces) {
      await run(
        "UPDATE notes SET status = 'trashed' WHERE id = ? AND scope = ?",
        [input.replaces, input.scope]
      );
    }
    await run("COMMIT");
  } catch (error) {
    await run("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
