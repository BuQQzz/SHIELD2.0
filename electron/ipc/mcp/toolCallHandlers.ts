/** IPC for running a tool call: MCP servers, connectors, SHIELD's own web, terminal, memory and plan tools */

import { ipcMain } from "electron";
import dns from "dns/promises";
import { mcpService } from "../../services/MCPService.js";
import { auditLogService } from "../../services/AuditLogService.js";
import { SettingsStorageService } from "../../services/SettingsStorageService.js";
import { getWebSearchService } from "../../services/WebSearchService.js";
import {
  isWebTool,
  runWebTool,
  WEB_SERVER_NAME,
} from "../../services/webTools.js";
import {
  callTerminalTool,
  isTerminalTool,
} from "../../services/terminalTool.js";
import {
  isMemoryTool,
  runMemoryTool,
} from "../../services/memory/memoryTools.js";
import {
  getMemoryIndex,
  getMemoryNotes,
  getMemoryScope,
} from "../memoryHandlers.js";
import { isPlanTool, runPlanTool } from "../../../src/config/plan.js";
import { isDelegateTool } from "../../../src/agents/delegate.js";
import type { MCPToolCall, MCPToolResult } from "../../services/MCPService.js";
import { ensurePageCache, fetchPageCached } from "../searchHandlers.js";
import { getConnectorService } from "../connectorHandlers.js";
import {
  connectorIdOfServer,
  splitConnectorTool,
} from "../../../src/config/connectors.js";

/**
 * The connector a call is for, and the tool's own name: by its server
 * ("ext:notion") or, as a model writes it, by the tool name's prefix
 * ("notion__search"), which the chat files under the filesystem server
 */
function connectorCall(
  request: MCPToolCall
): { id: string; tool: string } | null {
  const service = getConnectorService();
  if (!service) return null;
  const split = splitConnectorTool(request.tool);
  const byServer = connectorIdOfServer(request.serverName);
  if (byServer) {
    return {
      id: byServer,
      tool: split?.id === byServer ? split.tool : request.tool,
    };
  }
  return split && service.has(split.id) ? split : null;
}

const BROWSER_OPTIONS = { blockTrackers: true, useRandomUA: true };

/**
 * web_search / fetch_page, with the user's current Web Search settings.
 * Read per call, so switching web search off takes effect at once.
 */
async function callWebTool(request: MCPToolCall): Promise<MCPToolResult> {
  const { webSearch } = await SettingsStorageService.loadSettings();
  if (webSearch?.enabled && webSearch.cacheEnabled) {
    await ensurePageCache({ cacheExpiryHours: webSearch.cacheTTL / 60 });
  }
  return runWebTool(request.tool, request.arguments ?? {}, {
    enabled: webSearch?.enabled ?? false,
    maxResults: webSearch?.maxResults ?? 5,
    search: (query, maxResults) =>
      getWebSearchService().search(query, maxResults, {
        ...BROWSER_OPTIONS,
        timeout: 15000,
      }),
    fetchPage: async (url) =>
      (await fetchPageCached(url, { ...BROWSER_OPTIONS, timeout: 15000 }))
        .content,
    lookup: async (hostname) =>
      (await dns.lookup(hostname, { all: true })).map((a) => a.address),
  });
}

/** mcp:call-tool: runs one tool call and logs it */
export function registerToolCallHandlers() {
  // Call MCP tool
  ipcMain.handle("mcp:call-tool", async (_event, request) => {
    try {
      // SHIELD's own web and terminal tools are routed by name as well: a
      // model writes bare tool names, which the chat assumes are filesystem
      // tools. Commands run in the open session's project folder.
      const connector = connectorCall(request);
      const result = connector
        ? await getConnectorService()!.callTool(
            connector.id,
            connector.tool,
            request.arguments ?? {}
          )
        : request.serverName === WEB_SERVER_NAME || isWebTool(request.tool)
          ? await callWebTool(request)
          : isTerminalTool(request.tool)
            ? await callTerminalTool(
                request.tool,
                request.arguments ?? {},
                mcpService.getWorkspaceFolder()
              )
            : isMemoryTool(request.tool)
              ? await runMemoryTool(
                  request.tool,
                  request.arguments ?? {},
                  getMemoryIndex(),
                  { store: getMemoryNotes(), scope: getMemoryScope() }
                )
              : isPlanTool(request.tool)
                ? runPlanTool(request.arguments ?? {})
                : isDelegateTool(request.tool)
                  ? // Runs in the renderer, where the model sessions, the
                    // permission dialogs and the tools meet (useAgentTeam)
                    {
                      success: false,
                      error:
                        "delegate is handled by the app, not the tool server",
                    }
                  : await mcpService.callTool(request);

      // Log the tool call
      const logId = await auditLogService.logToolCall(
        request.serverName,
        request.tool,
        request.arguments,
        result.success
      );

      // Update log with result
      await auditLogService.updateLogResult(logId, result);

      return result;
    } catch (error) {
      console.error("Failed to call MCP tool:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });
}
