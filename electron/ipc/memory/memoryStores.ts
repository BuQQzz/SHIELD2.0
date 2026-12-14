/** SHIELD's memory index and notes, opened on first use, and keeping the index in step with saved chats */

import { app } from "electron";
import path from "path";
import { MemoryIndex } from "../../services/memory/memoryIndex.js";
import type { MemoryConversation } from "../../services/memory/memoryEntries.js";
import { MemoryNotesStore } from "../../services/memory/memoryNotesStore.js";

let index: MemoryIndex | null = null;

/** SHIELD's memory index, in its app data folder */
export function getMemoryIndex(): MemoryIndex {
  index ??= new MemoryIndex(
    path.join(app.getPath("userData"), "memory", "memory.db")
  );
  return index;
}

let notes: MemoryNotesStore | null = null;

/** SHIELD's memory notes, in their own file next to the index */
export function getMemoryNotes(): MemoryNotesStore {
  notes ??= new MemoryNotesStore(
    path.join(app.getPath("userData"), "memory", "notes.db")
  );
  return notes;
}

/** Index a conversation as it was just saved; failures only log */
export function indexConversation(conversation: MemoryConversation): void {
  getMemoryIndex()
    .indexConversation(conversation)
    .catch((error) =>
      console.error("[Memory] Could not index conversation:", error)
    );
}

export function forgetConversation(conversationId: string): void {
  getMemoryIndex()
    .removeConversation(conversationId)
    .catch((error) =>
      console.error("[Memory] Could not remove conversation:", error)
    );
}
