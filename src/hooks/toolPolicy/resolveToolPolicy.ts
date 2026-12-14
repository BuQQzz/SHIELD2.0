/** Which tools a session is offered and what happens to each call */

import { isDeletionTool, isMutatingTool } from "@/config/toolClassification";
import { isDeletingCommand } from "@/config/deletingCommand";
import { BASH_TOOL_NAME, bashToolFrom } from "@/config/bashTool";
import {
  isReadOnlyCommand,
  JOB_TOOL_NAMES,
  RUN_COMMAND_TOOL_NAME,
  TERMINAL_SERVER_NAME,
} from "@/config/commandSafety";
import { PLAN_SERVER_NAME, UPDATE_PLAN_TOOL_NAME } from "@/config/plan";
import { AGENTS_SERVER_NAME } from "@/agents/delegate";
import { DELEGATE_TOOL_NAME } from "@/agents/roles";
import { FILESYSTEM_TOOLS } from "@/types/settings";
import type { PermissionMode } from "@/types/settings";
import type { ToolDefinition } from "@/types/prompts";
import { connectorIdOfServer } from "../../config/connectors";
import type {
  ToolDecision,
  ToolPolicy,
  ToolPolicyInput,
} from "../useToolPolicy";

/** run_command as offered to a model with no background jobs */
export function withoutBackground(tool: ToolDefinition): ToolDefinition {
  const schema = tool.inputSchema as
    { properties?: Record<string, unknown> } | undefined;
  if (!schema?.properties || !("background" in schema.properties)) return tool;
  const { background: _background, ...properties } = schema.properties;
  return {
    ...tool,
    description: tool.description.replace(
      /no watch modes or prompts for input\. To keep one running[\s\S]*?when you are done\./,
      "no servers, watch modes or prompts for input."
    ),
    inputSchema: { ...schema, properties },
  };
}

/** SHIELD's own web tools come from this server (electron/services/webTools) */
export const WEB_SERVER_NAME = "web";

/**
 * SHIELD's memory of past conversations (electron/services/memory): offered
 * in chats and code sessions alike, and read-only, so it runs in every mode
 */
export const MEMORY_SERVER_NAME = "memory";

/**
 * Pure policy resolution, exported for testing without React.
 */
export function resolveToolPolicy({
  mode,
  allowedTools,
  serverTools,
  webSearchEnabled = false,
  fileTools = true,
  teamMode = false,
  folder,
  memoryTools = true,
  backgroundJobs = false,
}: ToolPolicyInput): ToolPolicy {
  const offered = backgroundJobs
    ? serverTools.map((tool) =>
        tool.name === RUN_COMMAND_TOOL_NAME ? bashToolFrom(tool) : tool
      )
    : serverTools
        .filter((tool) => !JOB_TOOL_NAMES.has(tool.name))
        .map((tool) =>
          tool.name === RUN_COMMAND_TOOL_NAME ? withoutBackground(tool) : tool
        );
  // The allowlist applies in every mode - a mode can narrow what the user
  // permitted, never widen it.
  const allowlisted = offered.filter((tool) =>
    tool.serverName === AGENTS_SERVER_NAME
      ? teamMode && fileTools
      : teamMode
        ? false
        : // Connectors touch no file on this PC: offered in chats too. The
          // Plugins page decides which of their tools are on.
          connectorIdOfServer(tool.serverName)
          ? true
          : tool.serverName === WEB_SERVER_NAME
            ? webSearchEnabled
            : tool.serverName === MEMORY_SERVER_NAME
              ? memoryTools || tool.name === "remember"
              : tool.serverName === TERMINAL_SERVER_NAME ||
                  tool.serverName === PLAN_SERVER_NAME
                ? fileTools
                : fileTools && allowedTools.includes(tool.name)
  );
  const allowedNames = new Set(allowlisted.map((tool) => tool.name));
  // A bash call reaches the policy as run_command (toolCallParsing.ts)
  if (allowedNames.has(BASH_TOOL_NAME)) allowedNames.add(RUN_COMMAND_TOOL_NAME);

  // In readonly the model is never told mutating tools exist, so it does not
  // propose them and the user never sees a refusal for something it could
  // not have known was off limits. Plan mode still advertises them, because
  // a plan has to be able to say "then I would write this file". The
  // terminal stays: read-only commands still run there.
  const advertisedTools =
    mode === "readonly"
      ? allowlisted.filter(
          (tool) =>
            !isMutatingTool(tool) ||
            tool.name === RUN_COMMAND_TOOL_NAME ||
            tool.name === BASH_TOOL_NAME ||
            JOB_TOOL_NAMES.has(tool.name)
        )
      : allowlisted;

  const decide: ToolPolicy["decide"] = (call) => {
    // The session's checklist changes nothing on the computer: it runs in
    // every mode, Ask included, and a plan is what Plan mode is for
    if (call.name === UPDATE_PLAN_TOOL_NAME) return "run";
    // A memory note the user asked for: SHIELD's own store, not a file, and
    // the user sees and removes notes in Settings › Memory
    if (call.name === "remember") return "run";
    // Handing work over changes nothing itself: the agent's own calls are
    // decided by the policy it works under
    if (call.name === DELEGATE_TOOL_NAME) return "run";
    // A job's output, or stopping it: only what the model itself started,
    // which was decided on when run_command started it
    if (JOB_TOOL_NAMES.has(call.name)) return "run";
    if (call.name === RUN_COMMAND_TOOL_NAME) {
      const command =
        "arguments" in call && typeof call.arguments?.command === "string"
          ? call.arguments.command
          : "";
      return decideCommand(mode, command, folder);
    }
    // A call carries only a name; the server's definition has its
    // read-only hint (web_search and fetch_page declare one)
    const tool = serverTools.find((known) => known.name === call.name) ?? call;
    const mutating = isMutatingTool(tool);

    // SHIELD's own file and web tools in Ask and Auto: only a delete asks
    // (the user's call, 2026-11-24: an approval for nearly every edit was
    // too much). A connected service's tools act outside the computer -
    // sending an email - and keep asking in Ask
    if ((mode === "ask" || mode === "auto") && ownTool(tool)) {
      return isDeletionTool(tool) ? "ask" : "run";
    }

    switch (mode) {
      case "ask":
        return "ask";

      // Everything the user knows SHIELD can do runs unattended - reads,
      // writes, edits, moves - except removing files, which always asks.
      // A tool SHIELD does not recognise also asks: it could do anything.
      case "auto": {
        if (isDeletionTool(tool)) return "ask";
        if (!mutating) return "run";
        const known =
          FILESYSTEM_TOOLS.includes(tool.name) || "annotations" in tool;
        return known ? "run" : "ask";
      }

      // Reads run so the plan is grounded in what is actually on disk - a
      // planner that cannot look at the file can only guess. Changes are
      // recorded as intended steps instead of being made.
      case "plan":
        return mutating ? "block" : "run";

      // Mutating tools are not advertised, but block them if one is called
      case "readonly":
        return mutating ? "block" : "run";
    }
  };

  return {
    advertisedTools,
    allows: (toolName) => allowedNames.has(toolName),
    decide,
    isPlanning: mode === "plan",
    mode,
    folder,
  };
}

/**
 * run_command: a command that can only read runs like any read; anything
 * else asks in Auto (every time - see useMCPDialogs), is recorded in Plan
 * and refused in Read-only.
 */
/**
 * Ask and Auto: a command runs unless it deletes (deletingCommand.ts).
 * Plan and Read-only: only a command that can just look runs.
 */
function decideCommand(
  mode: PermissionMode,
  command: string,
  folder?: string
): ToolDecision {
  if (mode === "ask" || mode === "auto") {
    return isDeletingCommand(command) ? "ask" : "run";
  }
  return isReadOnlyCommand(command, undefined, folder) ? "run" : "block";
}

/** SHIELD's own file and web tools, not a connected service's */
function ownTool(tool: { name: string; serverName?: string }): boolean {
  return (
    FILESYSTEM_TOOLS.includes(tool.name) ||
    tool.name === "web_search" ||
    tool.name === "fetch_page"
  );
}
