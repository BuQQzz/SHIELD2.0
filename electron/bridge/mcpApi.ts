import { ipcRenderer } from "electron";
import type {
  MCPToolCall,
  MCPToolResult,
  MCPServerConfig,
} from "../services/MCPService";
import type {
  AuditLogEntry,
  AuditLogQueryOptions,
} from "../services/AuditLogService";
import type { RunningTask } from "../../src/types/electron";
import type { MemoryNote, NoteKind } from "../../src/config/memoryNotes";

interface MCPAPI {
  initialize: () => Promise<{ success: boolean; error?: string }>;
  callTool: (request: MCPToolCall) => Promise<MCPToolResult>;
  listTools: (
    serverName: string
  ) => Promise<{ success: boolean; tools?: unknown[]; error?: string }>;
  listServers: () => Promise<{
    success: boolean;
    servers?: string[];
    error?: string;
  }>;
  getServerConfig: (
    serverName: string
  ) => Promise<{ success: boolean; config?: MCPServerConfig; error?: string }>;
  isReady: () => Promise<{ success: boolean; ready?: boolean; error?: string }>;
  chooseWorkspace: () => Promise<string | null>;
  setWorkspace: (
    folder: string | null
  ) => Promise<{ success: boolean; folder?: string | null; error?: string }>;
  /** Ends any command run_command is running, and what it started */
  stopCommands: () => Promise<{ success: boolean; stopped?: number }>;
  /** What the model started that is still running (Tasks running) */
  listTasks: () => Promise<{ success: boolean; tasks?: RunningTask[] }>;
  /** The user stops one of them */
  stopTask: (id: string) => Promise<{ success: boolean }>;
  /** SHIELD's memory notes (src/config/memoryNotes.ts) */
  notes: {
    /** Whose notes the open conversation uses: its folder, or the user's */
    setScope: (folder: string | null) => Promise<{ success: boolean }>;
    list: () => Promise<{
      success: boolean;
      notes?: MemoryNote[];
      error?: string;
    }>;
    add: (input: {
      folder?: string | null;
      kind: NoteKind;
      text: string;
    }) => Promise<{ success: boolean; note?: MemoryNote; error?: string }>;
    edit: (
      id: string,
      change: { text?: string; kind?: NoteKind }
    ) => Promise<{ success: boolean; note?: MemoryNote; error?: string }>;
    setStatus: (
      id: string,
      status: "active" | "stale"
    ) => Promise<{ success: boolean }>;
    trash: (id: string) => Promise<{ success: boolean }>;
    restore: (id: string) => Promise<{ success: boolean }>;
    emptyTrash: () => Promise<{ success: boolean; removed?: number }>;
    /** Notes about the user from a message they sent, as saved */
    fromUser: (message: string) => Promise<{
      success: boolean;
      saved?: { id: string; text: string; replaces?: string }[];
    }>;
    /** The prompt section for a session in `folder` (null: a chat) */
    section: (folder: string | null) => Promise<{
      success: boolean;
      section?: string;
      count?: number;
      toCheck?: MemoryNote[];
    }>;
  };
  /** SHIELD's memory of past conversations: the best matches for a message */
  searchMemory: (
    query: string,
    options?: {
      limit?: number;
      excludeConversation?: string;
      minMatched?: number;
      minShare?: number;
    }
  ) => Promise<{
    success: boolean;
    hits?: unknown[];
    notDone?: Record<string, string[]>;
    error?: string;
  }>;
  audit: {
    query: (
      options?: AuditLogQueryOptions
    ) => Promise<{ success: boolean; logs?: AuditLogEntry[]; error?: string }>;
    stats: () => Promise<{
      success: boolean;
      stats?: {
        totalCalls: number;
        approvedCalls: number;
        deniedCalls: number;
        byServer: Record<string, number>;
        byTool: Record<string, number>;
      };
      error?: string;
    }>;
    export: (
      outputPath: string
    ) => Promise<{ success: boolean; error?: string }>;
    clear: () => Promise<{ success: boolean; error?: string }>;
  };
}

export const mcpAPI: MCPAPI = {
  initialize: () => ipcRenderer.invoke("mcp:initialize"),
  callTool: (request) => ipcRenderer.invoke("mcp:call-tool", request),
  listTools: (serverName) => ipcRenderer.invoke("mcp:list-tools", serverName),
  listServers: () => ipcRenderer.invoke("mcp:list-servers"),
  getServerConfig: (serverName) =>
    ipcRenderer.invoke("mcp:get-server-config", serverName),
  isReady: () => ipcRenderer.invoke("mcp:is-ready"),
  chooseWorkspace: () => ipcRenderer.invoke("mcp:choose-workspace"),
  setWorkspace: (folder) => ipcRenderer.invoke("mcp:set-workspace", folder),
  stopCommands: () => ipcRenderer.invoke("mcp:stop-commands"),
  listTasks: () => ipcRenderer.invoke("mcp:list-tasks"),
  stopTask: (id: string) => ipcRenderer.invoke("mcp:stop-task", id),
  searchMemory: (query, options) =>
    ipcRenderer.invoke("memory:search", query, options),
  notes: {
    setScope: (folder) => ipcRenderer.invoke("memory:set-scope", folder),
    list: () => ipcRenderer.invoke("memory:notes-list"),
    add: (input) => ipcRenderer.invoke("memory:notes-add", input),
    edit: (id, change) => ipcRenderer.invoke("memory:notes-edit", id, change),
    setStatus: (id, status) =>
      ipcRenderer.invoke("memory:notes-status", id, status),
    trash: (id) => ipcRenderer.invoke("memory:notes-trash", id),
    restore: (id) => ipcRenderer.invoke("memory:notes-restore", id),
    emptyTrash: () => ipcRenderer.invoke("memory:notes-empty-trash"),
    section: (folder) => ipcRenderer.invoke("memory:notes-section", folder),
    fromUser: (message) =>
      ipcRenderer.invoke("memory:notes-from-user", message),
  },
  audit: {
    query: (options) => ipcRenderer.invoke("mcp:audit-query", options),
    stats: () => ipcRenderer.invoke("mcp:audit-stats"),
    export: (outputPath) => ipcRenderer.invoke("mcp:audit-export", outputPath),
    clear: () => ipcRenderer.invoke("mcp:audit-clear"),
  },
};
