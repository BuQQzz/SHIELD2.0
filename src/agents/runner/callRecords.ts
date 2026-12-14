/** An agent's tool calls as SHIELD describes and records them */

import type { ToolCallRequest } from "../../handlers/mcpToolHandler";
import type { MCPToolResult } from "../../types/electron";
import { isTestFile } from "../roles";
import type { AgentRole, VerifiedWork } from "../types";

export const pathOf = (call: ToolCallRequest) => {
  const a = call.arguments;
  const value = a.path ?? a.destination ?? a.source;
  return typeof value === "string" ? value : "";
};

export const shortPath = (path: string) =>
  path.split(/[\\/]/).slice(-2).join("/");

export function describeCall(role: AgentRole, call: ToolCallRequest): string {
  if (call.tool === "run_command") {
    const command = String(call.arguments.command ?? "").slice(0, 80);
    return `${role}: ran ${command}`;
  }
  const path = pathOf(call);
  return `${role}: ${call.tool}${path ? ` ${shortPath(path)}` : ""}`;
}

/** What the approval bar's Deny returns (useMCPDialogs) */
export const USER_DENIED = "User denied permission";

/** The text of a tool result, as the model would read it */
export function resultText(result: MCPToolResult): string {
  if (!result.success) return result.error ?? "";
  const data = result.data as
    { content?: { text?: string }[] } | string | undefined;
  if (typeof data === "string") return data;
  return (data?.content ?? []).map((part) => part.text ?? "").join("\n");
}

/** A line that checks a result: assert x == 1, expect(x).toBe(1), self.assertEqual(...) */
const CHECK_LINE = /\b(assert\w*|expect)\b|\.(toBe|toEqual|should)\b/;

/**
 * Checks in a test file that an edit changed or took out. A coder made a
 * failing test pass by rewriting its three old asserts to the new, wrong
 * values (2026-10-26); the report has to say so.
 */
export function changedChecks(edits: unknown): number {
  if (!Array.isArray(edits)) return 0;
  let count = 0;
  for (const edit of edits) {
    const { oldText, newText } = (edit ?? {}) as {
      oldText?: unknown;
      newText?: unknown;
    };
    if (typeof oldText !== "string" || typeof newText !== "string") continue;
    const kept = new Set(newText.split("\n").map((line) => line.trim()));
    count += oldText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => CHECK_LINE.test(line) && !kept.has(line)).length;
  }
  return count;
}

export function recordCall(
  work: VerifiedWork,
  call: ToolCallRequest,
  result: MCPToolResult
): void {
  const path = pathOf(call);
  const fileActions: Record<string, VerifiedWork["files"][number]["action"]> = {
    write_file: "written",
    edit_file: "edited",
    append_file: "edited",
    move_file: "moved",
    delete_file: "deleted",
    create_directory: "directory",
  };
  const action = fileActions[call.tool];
  if (action) {
    const changed =
      call.tool === "edit_file" && result.success && isTestFile(path)
        ? changedChecks(call.arguments.edits)
        : 0;
    work.files.push({
      path: shortPath(path) || path,
      action,
      ok: result.success,
      ...(changed ? { changedChecks: changed } : {}),
    });
    return;
  }
  if (call.tool === "run_command") {
    const text = resultText(result);
    const exit = /^Exit code (-?\d+)/.exec(text);
    const suspect = /but (\d+) lines? of the output look/.exec(text);
    work.commands.push({
      command: String(call.arguments.command ?? ""),
      exitCode: result.success && exit ? Number(exit[1]) : null,
      suspectLines: suspect ? Number(suspect[1]) : 0,
    });
  }
}
