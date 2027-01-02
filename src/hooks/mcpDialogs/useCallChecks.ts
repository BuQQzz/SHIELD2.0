/**
 * Checks that ask the file server before a call goes ahead: a rewrite of a
 * sizeable file, an ambiguous edit, warned-of folders that are not there,
 * and the scripts the model wrote that a command runs
 */

import { useCallback, useRef } from "react";
import { resultPayload } from "@/handlers/mcpToolHandler";
import { canonicalPath } from "@/handlers/mcpMessageHandler";
import { scriptsInCommand } from "@/config/commandSafety";
import {
  withoutMissingFolders,
  type PromptWarning,
} from "@/config/commandWarnings";
import { useConversationStore } from "@/stores/conversation-store";
import { modelWrittenFiles } from "@/handlers/workLedger";
import { keptLines } from "@/utils/keptLines";
import { ambiguousEdit, relaxedEdits } from "@/utils/editMatches";
import type { MCPToolResult } from "@/types/electron";
import {
  ambiguousMessage,
  HELD_TEXT,
  NOT_FOUND,
  nothingHeld,
  requestStart,
  REWRITE_KEEPS,
  REWRITE_MIN_BYTES,
  REWRITE_WARNING_MS,
  rewriteMessage,
  SCRIPT_PREVIEW_CHARS,
  writtenPath,
} from "./callChecks";

type CallTool = (request: {
  serverName: string;
  tool: string;
  arguments: Record<string, unknown>;
}) => Promise<MCPToolResult>;

export function useCallChecks(
  callTool: CallTool,
  workspaceFolder: string | undefined
) {
  /** Files the model wrote, edited or moved since SHIELD started (canonical paths) */
  const modelWritten = useRef<Set<string>>(new Set());

  /**
   * When each file was last sent back as a rewrite, and the text it came
   * with (canonical path). Confirming took the whole file again: 54 and 53 s
   * for the page and stylesheet of a small website (2026-12-30)
   */
  const rewriteWarned = useRef<Map<string, { at: number; text: string }>>(
    new Map()
  );

  const noteWrite = useCallback(
    (tool: string, args: Record<string, unknown>, result: MCPToolResult) => {
      const path = writtenPath(tool, args, result);
      if (!path) return;
      const key = canonicalPath(path, workspaceFolder);
      modelWritten.current.add(key);
      // Text kept for a file that has changed since would undo the change
      const warned = rewriteWarned.current.get(key);
      if (warned) warned.text = "";
    },
    [workspaceFolder]
  );

  /**
   * The reason to send back a write_file that would replace a sizeable
   * existing file, or null. Rewriting resends the whole file into the
   * model's context and has dropped working code ("a clean, working
   * version" that became a "simpler version"); the fix is usually a few
   * lines of edit_file. Sent back once: the same write within the next
   * minutes goes through, for a file that really changes throughout. Sent
   * with HELD_TEXT, it takes the text that was sent back.
   */
  const rewriteWarning = useCallback(
    async (
      tool: string,
      args: Record<string, unknown>,
      canAppend: boolean
    ): Promise<string | "ask" | null> => {
      if (tool !== "write_file" || typeof args.path !== "string") return null;
      const key = canonicalPath(args.path, workspaceFolder);
      const warned = rewriteWarned.current.get(key);
      const resent = warned && Date.now() - warned.at < REWRITE_WARNING_MS;
      const text = typeof args.content === "string" ? args.content : "";
      const asksForHeld = ["", HELD_TEXT].includes(text.trim());
      // Before anything shows or runs the call: it is now the whole write
      if (resent && asksForHeld && warned.text) args.content = warned.text;
      else if (text.trim() === HELD_TEXT) return nothingHeld(args.path);
      try {
        const info = await callTool({
          serverName: "filesystem",
          tool: "get_file_info",
          arguments: { path: args.path },
        });
        if (!info.success || (info.data as { isError?: unknown })?.isError) {
          return null; // A new file
        }
        const size = Number(
          resultPayload(info.data).match(/\bsize:\s*(\d+)/i)?.[1]
        );
        if (!(size > REWRITE_MIN_BYTES)) return null;
        // Nothing was kept to write: never blank the file instead
        if (resent && !args.content) return nothingHeld(args.path);
        if (resent) {
          const read = await callTool({
            serverName: "filesystem",
            tool: "read_text_file",
            arguments: { path: args.path },
          });
          if (!read.success) return "ask";
          const kept = keptLines(
            resultPayload(read.data),
            typeof args.content === "string" ? args.content : ""
          );
          return kept < REWRITE_KEEPS ? "ask" : null;
        }
        rewriteWarned.current.set(key, { at: Date.now(), text });
        return rewriteMessage(args.path, size, canAppend);
      } catch {
        return null;
      }
    },
    [callTool, workspaceFolder]
  );

  /**
   * The reason to send back an edit_file whose oldText matches several
   * places in the file (utils/editMatches.ts), or null. Not remembered:
   * the same ambiguous edit is sent back each time.
   */
  const ambiguityWarning = useCallback(
    async (tool: string, args: Record<string, unknown>) => {
      if (
        tool !== "edit_file" ||
        typeof args.path !== "string" ||
        !Array.isArray(args.edits)
      ) {
        return null;
      }
      try {
        const read = await callTool({
          serverName: "filesystem",
          tool: "read_text_file",
          arguments: { path: args.path },
        });
        if (!read.success || (read.data as { isError?: unknown })?.isError) {
          return null;
        }
        const content = resultPayload(read.data);
        // A miss only in blank lines or trailing spaces takes the file's text
        const edits = args.edits as unknown[];
        const relaxed = relaxedEdits(content, edits);
        if (relaxed) args.edits = relaxed;
        const found = ambiguousEdit(content, relaxed ?? edits);
        return found ? ambiguousMessage(args.path, found) : null;
      } catch {
        return null;
      }
    },
    [callTool]
  );

  /**
   * The warnings without "Deletes folders" entries for folders that are not
   * there, or that were made after the user's latest message: the model's
   * own test folder (g17 step 21: it made profiles/smoke for a smoke test,
   * and both commands that removed it were red). Asked of the file server,
   * which reaches only the project: a folder it cannot see, or any other
   * error, keeps its warning.
   */
  const existingWarnings = useCallback(
    async (warnings: PromptWarning[], folder?: string) => {
      const paths = warnings.flatMap((w) => w.folders ?? []).map((f) => f.path);
      if (paths.length === 0) return warnings;
      const missing = new Set<string>();
      await Promise.all(
        paths.map(async (path) => {
          const full =
            folder && !/^([/~\\$%]|[A-Za-z]:)/.test(path)
              ? `${folder.replace(/[/\\]+$/, "")}/${path}`
              : path;
          try {
            const info = await callTool({
              serverName: "filesystem",
              tool: "get_file_info",
              arguments: { path: full },
            });
            // A tool's own error comes back as success with isError set
            // and the message in its content
            if (
              !info.success ||
              (info.data as { isError?: unknown })?.isError
            ) {
              const text = info.success
                ? resultPayload(info.data)
                : String(info.error ?? "");
              if (NOT_FOUND.test(text)) missing.add(path);
              return;
            }
            const created = Date.parse(
              resultPayload(info.data).match(/^created: (.+)$/m)?.[1] ?? ""
            );
            if (created >= requestStart()) missing.add(path);
          } catch {
            // unknown: keep the warning
          }
        })
      );
      return withoutMissingFolders(warnings, (p) => missing.has(p));
    },
    [callTool]
  );

  /**
   * The scripts a command runs that the model wrote, with their contents:
   * written since SHIELD started, or earlier in the open conversation
   */
  const modelScriptsIn = useCallback(
    async (command: string) => {
      const written = new Set(modelWritten.current);
      const messages =
        useConversationStore.getState().currentConversation?.messages ?? [];
      for (const path of modelWrittenFiles(messages)) {
        written.add(canonicalPath(path, workspaceFolder));
      }
      const scripts = scriptsInCommand(command).filter((script) =>
        written.has(canonicalPath(script, workspaceFolder))
      );
      return Promise.all(
        scripts.map(async (path) => {
          try {
            const read = await callTool({
              serverName: "filesystem",
              tool: "read_text_file",
              arguments: { path },
            });
            return {
              path,
              content: read.success
                ? resultPayload(read.data).slice(0, SCRIPT_PREVIEW_CHARS)
                : undefined,
            };
          } catch {
            return { path };
          }
        })
      );
    },
    [callTool, workspaceFolder]
  );

  return {
    noteWrite,
    rewriteWarning,
    ambiguityWarning,
    existingWarnings,
    modelScriptsIn,
  };
}
