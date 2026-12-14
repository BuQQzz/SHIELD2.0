/** What a tool call is: its signature, its target and how it is described */

import type { ToolCallRequest } from "../mcpToolHandler";
import { hostOs, type HostOs } from "../../utils/platform";

export const FILE_EDIT_TOOLS = new Set([
  "write_file",
  "edit_file",
  "append_file",
  "move_file",
  "delete_file",
]);

const PATH_KEYS = ["path", "source", "destination"];

/**
 * Absolute and normalised, the way the host compares paths: on Windows
 * lower-cased and backslashed; on Linux and macOS case-sensitive with "/"
 * ("README.md" and "readme.md" are two files there, and treating them as one
 * answered a real second read from the turn's memory).
 */
export function canonicalPath(
  value: string,
  base?: string,
  os: HostOs = hostOs()
): string {
  if (os !== "windows") return canonicalPosixPath(value, base);
  let p = value.trim().replace(/\//g, "\\");
  const isAbsolute = /^[a-z]:\\/i.test(p) || p.startsWith("\\\\");
  if (!isAbsolute && base) {
    const rel = p.replace(/^\.(\\|$)/, "");
    p = rel ? `${base.replace(/\\+$/, "")}\\${rel}` : base;
  }
  return p.replace(/\\+$/, "").toLowerCase();
}

function canonicalPosixPath(value: string, base?: string): string {
  const text = value.trim();
  const full =
    text.startsWith("/") || !base
      ? text
      : `${base.replace(/\/+$/, "")}/${text}`;
  const parts: string[] = [];
  for (const segment of full.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return (full.startsWith("/") ? "/" : "") + parts.join("/");
}

/**
 * Identity of a call for the repeat check. "index.html" and
 * "C:\...\EXPERIMENT\index.html" are the same read; comparing raw
 * arguments let Qwen3-Coder read the same file twice in one turn.
 */
export function callSignature(
  toolCall: ToolCallRequest,
  workspaceFolder?: string,
  os: HostOs = hostOs()
): string {
  const args: Record<string, unknown> = { ...toolCall.arguments };
  for (const key of PATH_KEYS) {
    if (typeof args[key] === "string") {
      args[key] = canonicalPath(args[key] as string, workspaceFolder, os);
    }
  }
  if (Array.isArray(args.paths)) {
    args.paths = args.paths.map((p) =>
      typeof p === "string" ? canonicalPath(p, workspaceFolder, os) : p
    );
  }
  return `${toolCall.serverName}:${toolCall.tool}:${JSON.stringify(args)}`;
}

/** What a call acts on: a file or folder, a search query, a web page or a command */
export function callTarget(toolCall: ToolCallRequest): string | undefined {
  // delegate: the role it hands the work to
  if (toolCall.tool === "delegate") {
    const { role } = toolCall.arguments;
    return typeof role === "string" ? role.trim().toLowerCase() : undefined;
  }
  const { path, source, query, url, command, note } = toolCall.arguments;
  return [path, source, query, url, command, note].find(
    (value): value is string => typeof value === "string"
  );
}

/** "write_file C:\...\index.html" - the tool and what it would have touched */
export function describeCall(toolCall: ToolCallRequest): string {
  const target = callTarget(toolCall);
  return target ? `${toolCall.tool} ${target}` : toolCall.tool;
}

/**
 * Said to the model with the user's next message. The skipped call is still
 * in the model's history with no result after it, so it took the call as
 * done: after "continue" it wrote styles.css and app.js, then told the user
 * it had created index.html (2026-09-24).
 */
export function unrunToolCallsNote(calls: string[]): string {
  return `[Not run: your last tool call(s) were stopped before they ran (the turn was paused) and never executed, so nothing they would have done has happened: ${calls.join("; ")}. Make them again if they are still needed.]`;
}
