/**
 * Tool Policy
 *
 * Turns a permission mode plus the user's tool allowlist into the decisions
 * the rest of the app needs:
 *
 *   advertisedTools  what the model is told exists
 *   decide(tool)     run it, ask first, or record it without running
 *
 * Everything that varies by mode lives here. Callers ask the policy rather
 * than checking the mode themselves, so adding a mode does not mean hunting
 * for every `mode === "..."` in the codebase.
 */

import { useMemo } from "react";
import type { PermissionMode } from "@/types/settings";
import type { ToolDefinition } from "@/types/prompts";
import { resolveToolPolicy } from "./toolPolicy/resolveToolPolicy";

export {
  MEMORY_SERVER_NAME,
  WEB_SERVER_NAME,
  resolveToolPolicy,
  withoutBackground,
} from "./toolPolicy/resolveToolPolicy";

/**
 * What should happen when the model calls a tool.
 *
 * - run     execute immediately, no interruption
 * - ask     stop and wait for the user
 * - block   do not execute; record it as an intended step
 */
export type ToolDecision = "run" | "ask" | "block";

export interface ToolPolicy {
  /** Tools described to the model in the system prompt */
  advertisedTools: ToolDefinition[];
  /**
   * The user permits this tool at all: on the allowlist, or a web tool
   * with web search on. A mode may still ask or block it (see decide).
   */
  allows: (toolName: string) => boolean;
  /** What to do with a given tool call (run_command needs its arguments) */
  decide: (
    tool: ToolDefinition | { name: string; arguments?: Record<string, unknown> }
  ) => ToolDecision;
  /** True in plan mode, where changes are described rather than made */
  isPlanning: boolean;
  /** The mode this policy was derived from */
  mode: PermissionMode;
  /** The Code session's project folder, when there is one */
  folder?: string;
}

export interface ToolPolicyInput {
  mode: PermissionMode;
  /** Tools the user has enabled in Settings */
  allowedTools: string[];
  /** Tools the connected servers actually expose */
  serverTools: ToolDefinition[];
  /**
   * Settings > Web Search. The "web" server's tools (web_search,
   * fetch_page) are offered only when it is on; the allowlist covers the
   * filesystem tools.
   */
  webSearchEnabled?: boolean;
  /**
   * The file tools and the terminal belong to Code sessions. In a chat only
   * the web tools are offered, and a file tool the model calls anyway is
   * not permitted.
   */
  fileTools?: boolean;
  /**
   * The orchestrator of an agent team: it is offered delegate and nothing
   * else - no file tool, no terminal, no web, no plan (its plan is built from
   * its delegations). The sub-agents
   * work under the same policy resolved with this off.
   */
  teamMode?: boolean;
  /** The Code session's project folder: read-only commands may name it in full */
  folder?: string;
  /**
   * The memory search tools (search_memory, open_memory) are offered: off for
   * a hosted model the user's memory is not shared with (sharesMemory).
   * remember stays: it only adds a note.
   */
  memoryTools?: boolean;
  /**
   * A cloud model (handlers/runRules.ts): its terminal is bash, shaped as
   * in Claude Code and opencode (config/bashTool.ts), and it may run
   * commands in the background (command_output, stop_command). Local
   * models are offered run_command as it was, without them.
   */
  backgroundJobs?: boolean;
}

/**
 * React binding for {@link resolveToolPolicy}.
 */
export function useToolPolicy(input: ToolPolicyInput): ToolPolicy {
  const {
    mode,
    allowedTools,
    serverTools,
    webSearchEnabled,
    fileTools,
    teamMode,
    folder,
    memoryTools,
    backgroundJobs,
  } = input;

  return useMemo(
    () =>
      resolveToolPolicy({
        mode,
        allowedTools,
        serverTools,
        webSearchEnabled,
        fileTools,
        teamMode,
        folder,
        memoryTools,
        // Left out until 2026-11-24: no cloud model was ever offered its
        // background jobs or bash, though resolveToolPolicy's tests passed
        backgroundJobs,
      }),
    [
      mode,
      allowedTools,
      serverTools,
      webSearchEnabled,
      fileTools,
      teamMode,
      folder,
      memoryTools,
      backgroundJobs,
    ]
  );
}
