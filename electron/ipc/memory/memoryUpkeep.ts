/** Keeping memory true: re-indexing, notes about files that are gone, notes from summaries */

import fs from "fs";
import path from "path";
import { ConversationStorageService } from "../../services/ConversationStorageService.js";
import type { MemoryConversation } from "../../services/memory/memoryEntries.js";
import { MemoryNotesStore } from "../../services/memory/memoryNotesStore.js";
import {
  fileAnchors,
  folderScope,
  type NoteScope,
} from "../../../src/config/memoryNotes.js";
import {
  notesFromSummary,
  outdatedNumbers,
} from "../../../src/config/memoryNoteSources.js";
import { getMemoryIndex } from "./memoryStores.js";

/**
 * Indexes every saved conversation that changed since it was last indexed
 * (all of them the first time), and drops deleted ones. Run in the
 * background after start-up; one conversation at a time.
 */
export async function syncMemoryIndex(
  storage = new ConversationStorageService()
): Promise<number> {
  const memory = getMemoryIndex();
  const versions = await memory.indexedVersions();
  const { conversations } = await storage.listConversations();
  let indexed = 0;
  for (const meta of conversations) {
    const version = new Date(meta.updatedAt).getTime();
    if (versions.get(meta.id) === version) continue;
    const { conversation } = await storage.loadConversation(meta.id);
    if (!conversation) continue;
    await memory.indexConversation(
      conversation as unknown as MemoryConversation
    );
    indexed++;
  }
  const saved = new Set(conversations.map((c) => c.id));
  for (const id of versions.keys()) {
    if (!saved.has(id)) await memory.removeConversation(id);
  }
  return indexed;
}

/** File names in a folder, a few levels deep, for the staleness check */
function filesIn(folder: string, depth = 3): Set<string> {
  const names = new Set<string>();
  const walk = (dir: string, level: number) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (
        /^(\.git|node_modules|__pycache__|\.venv|venv|dist)$/.test(entry.name)
      )
        continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (level < depth) walk(full, level + 1);
      } else {
        names.add(entry.name);
        names.add(path.relative(folder, full).split(path.sep).join("/"));
      }
    }
  };
  walk(folder, 0);
  return names;
}

/**
 * Notes of the folder that name a file it no longer has are marked as
 * possibly out of date, for the user's memory check. No model, no reading
 * of file contents: names only.
 */
export async function flagMissingFiles(
  store: MemoryNotesStore,
  folder: string
): Promise<number> {
  const sessionScope = folderScope(folder);
  const notes = (await store.forScope(sessionScope)).filter(
    (note) => note.scope === sessionScope && note.status === "active"
  );
  const withFiles = notes.filter((note) => fileAnchors(note.anchors).length);
  if (withFiles.length === 0) return 0;
  const files = filesIn(folder);
  if (files.size === 0) return 0;
  let flagged = 0;
  for (const note of withFiles) {
    const missing = fileAnchors(note.anchors).find((anchor) => {
      const name = anchor.split("/").pop()!;
      return anchor.includes("<")
        ? !files.has(name)
        : !files.has(anchor.replace(/^\.\//, "")) && !files.has(name);
    });
    if (!missing) continue;
    const reason = `${missing.split("/").pop()} is not in the project`;
    if (await store.setStatus(note.id, "stale", reason)) flagged++;
  }
  return flagged;
}

/** Notes the summary request asks about: the project's newest few */
export const CHECKED_NOTES = 8;

/**
 * What a summary note means for memory: notes the model says its work
 * showed wrong are marked as possibly out of date (the user decides at the
 * next session's memory check), and its Facts and Decisions are saved as
 * the project's notes. Project notes only: a chat's summary is about the
 * conversation, not the user.
 */
export async function noteFromSummary(
  store: MemoryNotesStore,
  sessionScope: NoteScope,
  note: string,
  checked: { id: string; text: string }[]
): Promise<{ stale: number; saved: string[] }> {
  if (sessionScope === "user") return { stale: 0, saved: [] };
  let stale = 0;
  for (const i of outdatedNumbers(note, checked.length)) {
    const reason = "the last session's work suggested it changed";
    if (await store.setStatus(checked[i]!.id, "stale", reason)) stale++;
  }
  const saved: string[] = [];
  for (const candidate of notesFromSummary(
    note,
    sessionScope.slice("folder:".length)
  )) {
    const result = await store.merge(sessionScope, candidate);
    if (result && result.action !== "confirmed") {
      saved.push(`${result.action}: ${candidate.text}`);
    }
  }
  return { stale, saved };
}
