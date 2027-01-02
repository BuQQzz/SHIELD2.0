/** Checks on a tool call before it runs or is put to the user, and their messages */

import { isRemovalNote } from "@/services/historyCompaction";
import { isToolResultTurn } from "@/services/contextBreakdown";
import { isAgentsMd } from "@/config/agentsMd";
import { isDeletionTool } from "@/config/toolClassification";
import { leavesFolder, RUN_COMMAND_TOOL_NAME } from "@/config/commandSafety";
import { useConversationStore } from "@/stores/conversation-store";
import type { MCPToolResult } from "@/types/electron";
import type { AmbiguousEdit } from "@/utils/editMatches";
import type { ToolPolicy } from "@/hooks/useToolPolicy";

/**
 * A command that asks the user carries the model's reason, shown in the
 * permission bar. Qwen3-Coder left it out and asked to run set-radio.ps1 -
 * a script that switches the Wi-Fi radio - with nothing but the command
 * (2026-09-28); bounced, the model sends the call again with one.
 */
export const MISSING_REASON =
  'Not run: a command that needs the user\'s approval must include "reason" - one plain sentence telling the user what it will do, including what any script it runs does. Send the same command again with a reason.';

/**
 * Sent back when a write carries one of SHIELD's removal notes as content.
 * Qwen3-Coder copied "[7,253 characters, cleared to save space]" from its
 * trimmed history into write_file, replacing a working script.js - and
 * later PLAN.md - with that one line (2026-09-28).
 */
export const REMOVAL_NOTE_WRITE =
  "Not run: the text you sent is SHIELD's note that something was removed from your context, not file content - writing it would replace the file with that note. Read the file to see what it contains now, then send the real content.";

/** True when a write or edit would put a removal note into a file */
export function writesRemovalNote(
  tool: string,
  args: Record<string, unknown>
): boolean {
  if (tool === "write_file") {
    return typeof args.content === "string" && isRemovalNote(args.content);
  }
  if (tool === "edit_file" && Array.isArray(args.edits)) {
    return args.edits.some(
      (edit) =>
        typeof (edit as { newText?: unknown })?.newText === "string" &&
        isRemovalNote((edit as { newText: string }).newText)
    );
  }
  return false;
}

/** A write or edit of a project's AGENTS.md */
export function writesAgentsMd(
  tool: string,
  args: Record<string, unknown>
): boolean {
  return (
    (tool === "write_file" || tool === "edit_file") &&
    typeof args.path === "string" &&
    isAgentsMd(args.path)
  );
}

/** What a write or edit would put in the file, to read before approving */
export function proposedText(
  tool: string,
  args: Record<string, unknown>
): string | undefined {
  if (tool === "write_file" && typeof args.content === "string") {
    return args.content;
  }
  if (tool === "edit_file" && Array.isArray(args.edits)) {
    return args.edits
      .map((edit) => (edit as { newText?: unknown })?.newText)
      .filter((text): text is string => typeof text === "string")
      .join("\n\n---\n\n");
  }
  return undefined;
}

/** Existing files larger than this are not rewritten without a second try */
export const REWRITE_MIN_BYTES = 2500;
/** How long a sent-back rewrite of a file stays allowed */
export const REWRITE_WARNING_MS = 10 * 60_000;
/**
 * A sent-back rewrite that keeps less of the file's lines than this goes to
 * the user, even in Auto (utils/keptLines.ts). Qwen3.8 IQ1_M, asked to add
 * a section, saw only the first 4,915 of 6,101 characters (the read was
 * cut to fit) and rewrote the file from that, dropping its end; another
 * time it retyped the whole file at its size, changing lines (2026-11-05)
 */
export const REWRITE_KEEPS = 0.9;

/**
 * Content that stands for the text of a sent-back rewrite. Told to send
 * empty content instead, Bonsai 2.5 MTP found that made no sense, deleted
 * the files and wrote them again in full (2026-12-30)
 */
export const HELD_TEXT = "USE_HELD_TEXT";

export const rewriteMessage = (
  path: string,
  size: number,
  canAppend: boolean
) =>
  `Not run: ${path} already exists (${size.toLocaleString("en-US")} characters). ${canAppend ? "To add to its end, use append_file with only the new text. To change it, use" : "Change it with"} edit_file, replacing only the lines that need to change: rewriting resends the whole file into your context and can drop code that works. If most of the file really has to change, tell the user why. SHIELD is holding the text you sent: to write it as it is, call write_file with this path and the content ${HELD_TEXT}, without sending the text again.`;

export const nothingHeld = (path: string) =>
  `Not run: SHIELD is not holding any text for ${path}, and writing this would erase it. Send write_file with the whole content.`;

export const ambiguousMessage = (path: string, found: AmbiguousEdit) =>
  `Not run: the oldText of edit ${found.edit} is in ${path} ${found.lines.length} times (lines ${found.lines.join(", ")}), and edit_file changes only the first. Nothing was changed. Send the edit again with an oldText that matches one place only: include a line that is unique to the place you mean, such as the heading above it.`;

/** Longest script shown in the permission bar */
export const SCRIPT_PREVIEW_CHARS = 20_000;

/** The file a successful call wrote, if it wrote one */
export function writtenPath(
  tool: string,
  args: Record<string, unknown>,
  result: MCPToolResult
): string | undefined {
  if (!result.success || (result.data as { isError?: unknown })?.isError) {
    return undefined;
  }
  const key =
    tool === "write_file" || tool === "edit_file" || tool === "append_file"
      ? "path"
      : tool === "move_file"
        ? "destination"
        : undefined;
  const value = key ? args[key] : undefined;
  return typeof value === "string" ? value : undefined;
}

/**
 * Deletes and terminal commands are confirmed one by one, never "for the
 * session": approving one command must not approve the next, which could
 * be anything.
 */
export function asksEveryTime(tool: string): boolean {
  return isDeletionTool({ name: tool }) || tool === RUN_COMMAND_TOOL_NAME;
}

/**
 * What happens to a call: the policy's answer, with "Allow for session"
 * applied
 */
export function callDecision(
  policyDecision: ReturnType<ToolPolicy["decide"]>,
  tool: string,
  approvedForSession: boolean,
  writesInstructions: boolean
): ReturnType<ToolPolicy["decide"]> {
  return policyDecision === "ask" &&
    approvedForSession &&
    !asksEveryTime(tool) &&
    !writesInstructions
    ? "run"
    : // AGENTS.md is read into every future session: the user sees
      // and approves each change, even in Auto
      policyDecision === "run" && writesInstructions
      ? "ask"
      : policyDecision;
}

/** Why a call was not run in Plan or Read-only mode */
export function blockedMessage(tool: string, isPlanning: boolean): string {
  if (tool === RUN_COMMAND_TOOL_NAME) {
    return isPlanning
      ? "Plan mode: this command was NOT run and has been recorded as a step in your plan. Commands that only read (git status, git diff, listing, reading and searching files) still run. Continue planning."
      : "Read-only mode: only commands that only read (git status, git diff, listing, reading and searching files) run, so this command was NOT run.";
  }
  return isPlanning
    ? `Plan mode: '${tool}' was NOT executed and has been recorded as a step in your plan. Continue planning - you may still read files.`
    : `Read-only mode: '${tool}' changes files, so it was NOT executed.`;
}

/**
 * When the user's latest message was sent, less a little for clock
 * rounding; Infinity when there is none
 */
export function requestStart(): number {
  const messages =
    useConversationStore.getState().currentConversation?.messages ?? [];
  // Tool results are stored as user messages too
  const latest = [...messages]
    .reverse()
    .find((m) => m.role === "user" && !isToolResultTurn(m.content));
  const at = latest ? new Date(latest.timestamp).getTime() : NaN;
  return Number.isFinite(at) ? at - 2000 : Infinity;
}

/** A file server error for a path that is not there */
export const NOT_FOUND = /ENOENT|no such file|not found|does not exist/i;
/** The first path a filesystem call names outside `folder` (sh folders only) */
export function outsideFolderPath(
  toolCall: { serverName: string; arguments: Record<string, unknown> },
  folder?: string
): string | null {
  if (!folder?.startsWith("/") || toolCall.serverName !== "filesystem")
    return null;
  for (const key of ["path", "source", "destination"]) {
    const value = toolCall.arguments[key];
    if (
      typeof value === "string" &&
      /^[/~]/.test(value) &&
      leavesFolder(value, folder, true)
    ) {
      return value;
    }
  }
  return null;
}

/** Why a file tool aimed outside a Code session's folder is not run, or null */
export function outsideFolderError(
  toolCall: { serverName: string; arguments: Record<string, unknown> },
  folder?: string
): string | null {
  const outside = outsideFolderPath(toolCall, folder);
  return outside
    ? `${outside} is outside the project folder (${folder}); the file tools only reach files inside it. For a folder such as /tmp, use run_command.`
    : null;
}

/** For run_command: the command, and the model's reason for it */
export function commandAndReason(toolCall: {
  tool: string;
  arguments: Record<string, unknown>;
}): { command: string | undefined; reason: string } {
  const command =
    toolCall.tool === RUN_COMMAND_TOOL_NAME
      ? String(toolCall.arguments.command ?? "")
      : undefined;
  const reason =
    typeof toolCall.arguments.reason === "string"
      ? toolCall.arguments.reason.trim()
      : "";
  return { command, reason };
}
