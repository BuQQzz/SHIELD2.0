import {
  BrowserWindow,
  dialog,
  ipcMain,
  type OpenDialogOptions,
} from "electron";
import { registerAuditHandlers } from "./mcp/auditHandlers.js";
import { registerToolCallHandlers } from "./mcp/toolCallHandlers.js";
import fs from "fs/promises";
import path from "path";
import { mcpService } from "../services/MCPService.js";
import { auditLogService } from "../services/AuditLogService.js";
import { WEB_SERVER_NAME, WEB_TOOLS } from "../services/webTools.js";
import {
  killTree,
  stopRunningCommands,
  terminalTools,
  TERMINAL_SERVER_NAME,
} from "../services/terminalTool.js";
import { runningTasks, stopTask } from "../services/runningTasks.js";
import {
  MEMORY_SERVER_NAME,
  MEMORY_TOOLS,
} from "../services/memory/memoryTools.js";
import { PLAN_SERVER_NAME, UPDATE_PLAN_TOOL } from "../../src/config/plan.js";
import {
  AGENTS_SERVER_NAME,
  DELEGATE_TOOL,
} from "../../src/agents/delegate.js";
import { getConnectorService } from "./connectorHandlers.js";
import {
  connectorIdOfServer,
  connectorServerName,
} from "../../src/config/connectors.js";

/**
 * Register all MCP (Model Context Protocol) related IPC handlers
 */
export async function registerMcpHandlers() {
  // Initialize MCP and audit log services
  ipcMain.handle("mcp:initialize", async () => {
    try {
      await auditLogService.initialize();
      await mcpService.initialize();
      return { success: true };
    } catch (error) {
      console.error("Failed to initialize MCP:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // List available tools
  ipcMain.handle("mcp:list-tools", async (_event, serverName) => {
    try {
      const connectorId = connectorIdOfServer(serverName);
      const tools = connectorId
        ? (getConnectorService()?.listTools(connectorId) ?? [])
        : serverName === WEB_SERVER_NAME
          ? WEB_TOOLS
          : serverName === TERMINAL_SERVER_NAME
            ? terminalTools()
            : serverName === MEMORY_SERVER_NAME
              ? MEMORY_TOOLS
              : serverName === PLAN_SERVER_NAME
                ? [UPDATE_PLAN_TOOL]
                : serverName === AGENTS_SERVER_NAME
                  ? [DELEGATE_TOOL]
                  : await mcpService.listTools(serverName);
      return { success: true, tools };
    } catch (error) {
      console.error("Failed to list MCP tools:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Get server configuration
  ipcMain.handle("mcp:list-servers", async () => {
    try {
      // The web and terminal tools are always listed; Settings > Web Search
      // and the open conversation (code sessions only) decide whether the
      // model is offered them (useToolPolicy)
      return {
        success: true,
        servers: [
          ...mcpService.getConnectedServers(),
          WEB_SERVER_NAME,
          TERMINAL_SERVER_NAME,
          MEMORY_SERVER_NAME,
          PLAN_SERVER_NAME,
          AGENTS_SERVER_NAME,
          ...(getConnectorService()?.connectedIds() ?? []).map(
            connectorServerName
          ),
        ],
      };
    } catch (error) {
      console.error("Failed to list MCP servers:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Stop pressed: end any running command and what it started
  ipcMain.handle("mcp:stop-commands", async () => ({
    success: true,
    stopped: stopRunningCommands(),
  }));

  // Tasks running: what the model started that is still going, and the
  // user's Stop on one (runningTasks.ts)
  ipcMain.handle("mcp:list-tasks", async () => ({
    success: true,
    tasks: runningTasks(),
  }));
  ipcMain.handle("mcp:stop-task", async (_event, id: unknown) => ({
    success: typeof id === "string" && stopTask(id, killTree),
  }));

  ipcMain.handle("mcp:get-server-config", async (_event, serverName) => {
    try {
      const config = mcpService.getServerConfig(serverName);
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Ask the user for a workspace folder. Returns the path, or null if they
  // cancelled. Nothing changes until mcp:set-workspace is called with it.
  ipcMain.handle("mcp:choose-workspace", async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"],
      title: "Choose a folder for SHIELD",
      message: "SHIELD's file tools will only be able to use this folder",
      defaultPath: mcpService.getWorkspaceFolder() ?? undefined,
    };
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  // Point file tools at a folder (or back to the defaults with null) and
  // wait for the filesystem server to restart with it.
  ipcMain.handle("mcp:set-workspace", async (_event, folder: unknown) => {
    try {
      if (folder !== null) {
        if (typeof folder !== "string" || !path.isAbsolute(folder)) {
          return { success: false, error: "Folder must be an absolute path" };
        }
        const stats = await fs.stat(folder).catch(() => null);
        if (!stats?.isDirectory()) {
          return { success: false, error: `Not a folder: ${folder}` };
        }
      }
      await mcpService.setWorkspaceFolder(folder);
      return { success: true, folder: mcpService.getWorkspaceFolder() };
    } catch (error) {
      console.error("Failed to set workspace folder:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Check if MCP is ready
  ipcMain.handle("mcp:is-ready", async () => {
    try {
      const ready = mcpService.isReady();
      return { success: true, ready };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  registerToolCallHandlers();
  registerAuditHandlers();
}
