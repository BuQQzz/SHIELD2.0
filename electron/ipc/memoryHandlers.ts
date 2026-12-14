import { ipcMain } from "electron";
import { setMemoryHooks } from "../../src/services/llamaServer/memoryHooks.js";
import {
  CHECKS_PER_SESSION,
  folderScope,
  notesForPrompt,
  notesSection,
  type NoteKind,
  type NoteScope,
} from "../../src/config/memoryNotes.js";
import { userNotesFrom } from "../../src/config/memoryNoteSources.js";
import { getMemoryIndex, getMemoryNotes } from "./memory/memoryStores.js";

import {
  CHECKED_NOTES,
  flagMissingFiles,
  noteFromSummary,
  syncMemoryIndex,
} from "./memory/memoryUpkeep.js";

export {
  forgetConversation,
  getMemoryIndex,
  getMemoryNotes,
  indexConversation,
} from "./memory/memoryStores.js";
export {
  flagMissingFiles,
  noteFromSummary,
  syncMemoryIndex,
} from "./memory/memoryUpkeep.js";

/**
 * Whose notes the open conversation reads and the remember tool writes:
 * its folder in a code session, the user's in a chat. Set by the renderer
 * when the open conversation changes (memory:set-scope).
 */
let scope: NoteScope = "user";

export function getMemoryScope(): NoteScope {
  return scope;
}

export function registerMemoryHandlers(): void {
  setMemoryHooks({
    notesToCheck: async () => {
      if (scope === "user") return [];
      const notes = await getMemoryNotes().forScope(scope);
      return notes
        .filter((note) => note.scope === scope)
        .slice(0, CHECKED_NOTES)
        .map(({ id, text }) => ({ id, text }));
    },
    onNote: (note, checked) => {
      noteFromSummary(getMemoryNotes(), scope, note, checked)
        .then(({ stale, saved }) => {
          if (stale || saved.length) {
            console.log(
              `[Memory] From the summary: ${stale} note(s) marked possibly out of date; ${saved.length} saved${saved.length ? `\n  ${saved.join("\n  ")}` : ""}`
            );
          }
        })
        .catch((error) =>
          console.error("[Memory] Could not keep the summary's notes:", error)
        );
    },
  });

  // The renderer's automatic recall: a couple of matches for the message
  // being sent, from other conversations
  ipcMain.handle(
    "memory:search",
    async (
      _event,
      query: string,
      options?: {
        limit?: number;
        excludeConversation?: string;
        minMatched?: number;
        minShare?: number;
      }
    ) => {
      try {
        const memory = getMemoryIndex();
        const hits = await memory.search(String(query ?? ""), {
          limit: Math.min(5, options?.limit ?? 3),
          excludeConversation: options?.excludeConversation,
          minMatched: options?.minMatched,
          minShare: options?.minShare,
        });
        // Changes those sessions' records show were never made
        const notDone = Object.fromEntries(
          await memory.notDoneFor(hits.map((hit) => hit.conversationId))
        );
        return { success: true, hits, notDone };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  // Memory notes (src/config/memoryNotes.ts): Settings › Memory and the
  // prompt's "What you remember" section
  const failure = (error: unknown) => ({
    success: false,
    error: error instanceof Error ? error.message : String(error),
  });
  ipcMain.handle("memory:set-scope", (_event, folder: string | null) => {
    scope = folderScope(folder);
    return { success: true, scope };
  });
  ipcMain.handle("memory:notes-list", async () => {
    try {
      return { success: true, notes: await getMemoryNotes().list() };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle(
    "memory:notes-add",
    async (
      _event,
      input: { folder?: string | null; kind: NoteKind; text: string }
    ) => {
      try {
        const result = await getMemoryNotes().add({
          scope: folderScope(input.folder),
          kind: input.kind,
          text: input.text,
        });
        return result.ok
          ? { success: true, note: result.note }
          : { success: false, error: result.reason };
      } catch (error) {
        return failure(error);
      }
    }
  );
  ipcMain.handle(
    "memory:notes-edit",
    async (_event, id: string, change: { text?: string; kind?: NoteKind }) => {
      try {
        const result = await getMemoryNotes().edit(id, change);
        return result.ok
          ? { success: true, note: result.note }
          : { success: false, error: result.reason };
      } catch (error) {
        return failure(error);
      }
    }
  );
  ipcMain.handle(
    "memory:notes-status",
    async (_event, id: string, status: "active" | "stale") => {
      try {
        return {
          success: await getMemoryNotes().setStatus(id, status),
        };
      } catch (error) {
        return failure(error);
      }
    }
  );
  ipcMain.handle("memory:notes-trash", async (_event, id: string) => {
    try {
      return { success: await getMemoryNotes().trash(id) };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle("memory:notes-restore", async (_event, id: string) => {
    try {
      return { success: await getMemoryNotes().restore(id) };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle("memory:notes-empty-trash", async () => {
    try {
      return { success: true, removed: await getMemoryNotes().emptyTrash() };
    } catch (error) {
      return failure(error);
    }
  });
  // What the user said about themselves in a message they sent: saved as
  // their notes, each shown with an Undo (MemoryCheckCard)
  ipcMain.handle("memory:notes-from-user", async (_event, message: string) => {
    try {
      const store = getMemoryNotes();
      const saved = [];
      for (const candidate of userNotesFrom(String(message ?? ""))) {
        const result = await store.merge("user", candidate);
        if (result?.note && result.action !== "confirmed") {
          saved.push({
            id: result.note.id,
            text: result.note.text,
            replaces: result.note.replaces,
          });
        }
      }
      return { success: true, saved };
    } catch (error) {
      return failure(error);
    }
  });

  // The section a session's prompt starts with; read once per session, so
  // a note saved mid-session changes no prompt the server has cached
  ipcMain.handle(
    "memory:notes-section",
    async (_event, folder: string | null) => {
      try {
        const store = getMemoryNotes();
        const sessionScope = folderScope(folder);
        if (folder) await flagMissingFiles(store, folder).catch(() => 0);
        const all = await store.forScope(sessionScope);
        const picked = notesForPrompt(all, sessionScope);
        await store.markUsed(picked.map((note) => note.id));
        return {
          success: true,
          section: notesSection(
            picked,
            sessionScope,
            all.length - picked.length
          ),
          count: picked.length,
          // For the memory check card: the ones to ask about this session
          toCheck: all
            .filter((note) => note.status === "stale")
            .slice(0, CHECKS_PER_SESSION),
        };
      } catch (error) {
        return failure(error);
      }
    }
  );

  // Catch up once the window is up, so start-up is not slowed
  setTimeout(() => {
    const started = Date.now();
    syncMemoryIndex()
      .then((count) =>
        console.log(
          `[Memory] Index up to date: ${count} conversation(s) indexed in ${Date.now() - started} ms`
        )
      )
      .catch((error) => console.error("[Memory] Index sync failed:", error));
  }, 5000);
}
