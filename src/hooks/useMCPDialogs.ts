/**
 * MCP Permission Hook
 *
 * Owns the approve/deny workflow for MCP tool calls.
 *
 * Previously the pending promise was parked on `window._mcpToolResolve`, a
 * single global slot: a second request would overwrite the first, leaving the
 * earlier tool call hung forever with no error. The pending request now lives
 * in a ref alongside its resolver, so a request that arrives while another is
 * open is rejected explicitly rather than silently dropped.
 */

import { useState, useCallback, useRef } from "react";
import { useGenerationStore } from "@/store/generationStore";
import type { ToolCallRequest } from "@/handlers/mcpToolHandler";
import { callTarget } from "@/handlers/mcpMessageHandler";
import type { MCPToolResult } from "@/types/electron";
import { useSettingsStore } from "@/store/settingsStore";
import type { ToolPolicy } from "@/hooks/useToolPolicy";
import { promptWarnings } from "@/config/commandWarnings";
import { savePlanFromCall } from "@/handlers/sessionPlan";
import {
  asksEveryTime,
  blockedMessage,
  callDecision,
  commandAndReason,
  MISSING_REASON,
  outsideFolderError,
  writesAgentsMd,
} from "./mcpDialogs/callChecks";
import { prepareCall } from "./mcpDialogs/prepareCall";
import {
  pendingRequestFor,
  type PendingToolRequest,
} from "./mcpDialogs/pendingRequest";
import { useCallChecks } from "./mcpDialogs/useCallChecks";

export { outsideFolderPath } from "./mcpDialogs/callChecks";
export type { PendingToolRequest } from "./mcpDialogs/pendingRequest";

interface UseMCPDialogsProps {
  callTool: (request: {
    serverName: string;
    tool: string;
    arguments: Record<string, unknown>;
  }) => Promise<MCPToolResult>;
  /** Decides which calls stop for a prompt and whether they run at all */
  policy: ToolPolicy;
  /** The open conversation: "Allow for session" holds for it alone */
  chatId?: string;
}

export function useMCPDialogs({
  callTool,
  policy: defaultPolicy,
  chatId,
}: UseMCPDialogsProps) {
  const [pendingRequest, setPendingRequest] =
    useState<PendingToolRequest | null>(null);
  /** The tool currently executing, so the UI can show it in flight */
  const [runningTool, setRunningTool] = useState<{
    tool: string;
    serverName: string;
    /** The file, folder, query or page it acts on */
    target?: string;
  } | null>(null);
  const resolverRef = useRef<((result: MCPToolResult) => void) | null>(null);
  /** Requests waiting for the open one to be answered, oldest first */
  const waitingRef = useRef<(() => void)[]>([]);
  /** An approved call is running; further clicks do nothing */
  const approvalInFlight = useRef(false);
  /**
   * Tools the user chose "Allow for session" on, per conversation (keyed
   * "<chat>\n<tool>"): allowing a tool in one chat doesn't allow it in
   * another. Kept in memory only, so closing SHIELD resets it; deletes are
   * never added.
   */
  const sessionApproved = useRef<Set<string>>(new Set());
  const chatRef = useRef(chatId);
  chatRef.current = chatId;
  const sessionKey = (tool: string) => `${chatRef.current ?? ""}\n${tool}`;
  const { settings, updateSettings } = useSettingsStore();
  const workspaceFolder = settings.mcp.workspaceFolder;
  const {
    noteWrite,
    rewriteWarning,
    ambiguityWarning,
    existingWarnings,
    modelScriptsIn,
  } = useCallChecks(callTool, workspaceFolder);

  /** Settle the open request and clear it */
  const settle = useCallback((result: MCPToolResult) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPendingRequest(null);
    resolve?.(result);
    // The next request waiting to be shown
    waitingRef.current.shift()?.();
  }, []);

  /**
   * Entry point for every tool call the model makes.
   */
  const handleToolCallRequest = useCallback(
    async (
      request: ToolCallRequest,
      // A sub-agent's calls are decided by the worker policy, not the
      // orchestrator's; the same prompts and permission bar serve both
      options: { policy?: ToolPolicy; agent?: string } = {}
    ): Promise<MCPToolResult> => {
      const policy = options.policy ?? defaultPolicy;
      const prepared = prepareCall(request, policy, options.agent);
      if ("refused" in prepared) return prepared.refused;
      const { toolCall } = prepared;

      const policyDecision = policy.decide({
        name: toolCall.tool,
        arguments: toolCall.arguments,
      });
      const writesInstructions = writesAgentsMd(
        toolCall.tool,
        toolCall.arguments
      );
      let decision = callDecision(
        policyDecision,
        toolCall.tool,
        sessionApproved.current.has(sessionKey(toolCall.tool)),
        writesInstructions
      );

      // Recorded as an intended step rather than performed. In plan mode this
      // is only ever a mutating tool - reads still run, so the plan can be
      // based on what is actually in the files.
      if (decision === "block") {
        return {
          success: false,
          blocked: true,
          error: blockedMessage(toolCall.tool, policy.isPlanning),
        };
      }

      // A whole existing file rewritten is sent back once; sent again
      // shorter, the user decides
      const rewrite = await rewriteWarning(
        toolCall.tool,
        toolCall.arguments,
        policy.allows("append_file")
      );
      if (rewrite === "ask") decision = "ask";
      else if (rewrite) return { success: false, error: rewrite };

      // An edit that would change the first of several matches, never
      const ambiguous = await ambiguityWarning(
        toolCall.tool,
        toolCall.arguments
      );
      if (ambiguous) return { success: false, error: ambiguous };

      // A file tool aimed outside a Code session's folder: the filesystem
      // server is scoped to it and refuses, so asking the user first only
      // asks them to approve a call that fails (g11 step 1: Move to Trash
      // for /tmp/spendtest, approved, then "Access denied")
      const outside = outsideFolderError(toolCall, policy.folder);
      if (outside) return { success: false, error: outside };

      // Reads in auto/plan/readonly run without interrupting the user
      if (decision === "run") {
        console.log(
          `[MCP] ${policy.mode} mode: running ${toolCall.tool} without prompting`
        );
        setRunningTool({
          tool: toolCall.tool,
          serverName: toolCall.serverName,
          target: callTarget(toolCall),
        });
        try {
          const result = await callTool({
            serverName: toolCall.serverName,
            tool: toolCall.tool,
            arguments: toolCall.arguments,
          });
          noteWrite(toolCall.tool, toolCall.arguments, result);
          savePlanFromCall(toolCall.tool, toolCall.arguments, result);
          return result;
        } finally {
          setRunningTool(null);
        }
      }

      const { command, reason } = commandAndReason(toolCall);
      if (command !== undefined && !reason) {
        return { success: false, error: MISSING_REASON };
      }
      const modelScripts =
        command !== undefined ? await modelScriptsIn(command) : undefined;
      const warnings = await existingWarnings(
        promptWarnings(toolCall.arguments, policy.folder),
        policy.folder
      );

      // One request is shown at a time. Agents working at the same time
      // (agents/parallel.ts) wait their turn rather than being refused
      while (resolverRef.current) {
        await new Promise<void>((free) => waitingRef.current.push(free));
      }
      // Stopped while it waited: not put to the user at all
      if (useGenerationStore.getState().stopRequested) {
        return { success: false, error: "Not run: the user stopped the work" };
      }

      return new Promise<MCPToolResult>((resolve) => {
        resolverRef.current = resolve;
        setPendingRequest(
          pendingRequestFor(toolCall, {
            command,
            reason,
            warnings,
            modelScripts,
            writesInstructions,
            agent: options.agent,
          })
        );
      });
    },
    [
      defaultPolicy,
      callTool,
      noteWrite,
      modelScriptsIn,
      existingWarnings,
      rewriteWarning,
    ]
  );

  /**
   * User approved. `remember` promotes the tool so it stops asking.
   */
  const handleApprove = useCallback(
    async (remember: boolean) => {
      const request = pendingRequest;
      // One click, one run: a second click on Allow while the first is
      // running would call the tool twice (a write, a command)
      if (!request || !resolverRef.current || approvalInFlight.current) return;
      approvalInFlight.current = true;
      setPendingRequest(null);

      // "Allow for session": stop asking for this tool until SHIELD closes.
      // It used to widen the saved allowlist, which did nothing once every
      // tool was allowed by default. Never for deletes or commands - each
      // is confirmed.
      if (
        remember &&
        !asksEveryTime(request.toolName) &&
        !request.instructionsFile
      ) {
        sessionApproved.current.add(sessionKey(request.toolName));
      }

      setRunningTool({
        tool: request.toolName,
        serverName: request.serverName,
        target: request.targetPath ?? request.webTarget ?? request.command,
      });

      try {
        const result = await callTool({
          serverName: request.serverName,
          tool: request.toolName,
          arguments: request.arguments,
        });
        console.log("[MCP] Tool result:", result);
        noteWrite(request.toolName, request.arguments, result);
        settle(result);
      } catch (error) {
        console.error("[MCP] Tool call failed:", error);
        settle({
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      } finally {
        setRunningTool(null);
        approvalInFlight.current = false;
      }
    },
    [pendingRequest, callTool, settings.mcp, updateSettings, settle, noteWrite]
  );

  /**
   * User declined. Too late once the approved call is running.
   */
  const handleDeny = useCallback(() => {
    if (approvalInFlight.current) return;
    console.log("[MCP] User denied tool request");
    // With the warnings the user saw: told only "denied", the model had to
    // guess why its test that deleted the users folder was refused (g23
    // step 15)
    const shown = (pendingRequest?.warnings ?? []).map((w) => w.text);
    settle({
      success: false,
      error:
        shown.length > 0
          ? `User denied permission. The prompt showed SHIELD's warning: ${shown.join("; ")}.`
          : "User denied permission",
    });
  }, [settle, pendingRequest]);

  return {
    pendingRequest,
    runningTool,
    handleToolCallRequest,
    handleApprove,
    handleDeny,
  };
}
