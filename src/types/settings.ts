export interface ModelSettings {
  temperature: number;
  topP: number;
  topK: number;
  repeatPenalty: number;
  /** Unused - context size is chosen per model (contextByModel) */
  contextLength: number;
  /** Context size chosen per library model id; absent = recommended */
  contextByModel?: Record<string, number>;
  /**
   * Models the user runs without speculative decoding (Library › context
   * menu), for the GPU memory it takes
   */
  draftingOff?: string[];
  /** Models whose "runs partly from system RAM" explanation was dismissed */
  ramNoticeSeen?: string[];
  /**
   * Load the last model when SHIELD starts. Off by default: a large model
   * takes the GPU and up to ~12 GB of RAM, so loading is the user's call.
   */
  loadOnStartup?: boolean;
  /** Library id of the last model loaded, offered first at startup */
  lastModelId?: string;
  maxTokens: number;
  /**
   * Use the sampling the loaded model recommends (its file, else SHIELD's
   * catalog) instead of temperature/topP/topK/repeatPenalty above. Absent
   * means on.
   */
  useModelSampling?: boolean;
}

export interface SystemSettings {
  systemPrompt: string;
  autoSave: boolean;
  confirmDelete: boolean;
  theme: "light" | "dark" | "system";
  modelDirectory?: string; // Custom directory for model storage
  huggingFaceToken?: string; // HuggingFace API token for gated models (stored securely)
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface PrivacySettings {
  // Privacy is built-in by design - no telemetry or analytics
}

export interface WebSearchSettings {
  enabled: boolean;
  maxResults: number;
  cacheEnabled: boolean;
  cacheTTL: number; // in minutes
  provider: "duckduckgo";
  showReasoning: boolean; // Show LLM's step-by-step reasoning for web search answers
}

/**
 * How much autonomy MCP tool calls are granted.
 *
 * - ask      every tool call prompts (default)
 * - auto     reads run immediately, mutating tools still prompt
 * - plan     the model states what it intends to do, nothing executes
 * - readonly mutating tools are not even offered to the model
 */
export type PermissionMode = "ask" | "auto" | "plan" | "readonly";

export interface MCPSettings {
  enabled: boolean;
  /** How much autonomy tool calls get this turn */
  mode: PermissionMode;
  allowedTools: string[];
  auditLogRetentionDays: number;
  /** Max tool calls executed in a single round */
  maxToolCallsPerTurn: number;
  /** Max tool -> result -> tool cycles in a single turn */
  maxToolRounds: number;
  /**
   * Cloud models: US dollars one task may cost before SHIELD pauses it and
   * asks whether to go on. Unset or 0: no limit.
   */
  spendLimit?: number;
  /**
   * Folder file tools may use. Unset means the defaults (Documents and
   * Desktop). Chosen from the folder chip next to the composer.
   */
  workspaceFolder?: string;
}

export interface AppSettings {
  model: ModelSettings;
  system: SystemSettings;
  privacy: PrivacySettings;
  webSearch: WebSearchSettings;
  mcp: MCPSettings;
}

// Import the default prompt from systemPrompts config
import { getDefaultSystemPrompt } from "../config/systemPrompts";

/** Mirrors electron/services/settings/SettingsCategories.ts.
 *
 * Every tool @modelcontextprotocol/server-filesystem exposes (2026.8.x).
 * All allowed by default: the permission mode (Ask / Auto / Plan /
 * Read-only) decides what needs approval, so the allowlist only exists for
 * users who want to switch individual tools off.
 */
export const FILESYSTEM_TOOLS = [
  "read_text_file",
  "read_media_file",
  "read_multiple_files",
  "read_file",
  "list_directory",
  "list_directory_with_sizes",
  "directory_tree",
  "search_files",
  "get_file_info",
  "list_allowed_directories",
  "write_file",
  "edit_file",
  "create_directory",
  "move_file",
  // SHIELD's own: moves to the Recycle Bin (the server has no delete)
  "delete_file",
  // SHIELD's own: adds to the end (the server can only replace)
  "append_file",
];

export const DEFAULT_SETTINGS: AppSettings = {
  model: {
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    repeatPenalty: 1.1,
    contextLength: 4096,
    maxTokens: 2048,
  },
  system: {
    systemPrompt: getDefaultSystemPrompt(),
    autoSave: true,
    confirmDelete: true,
    theme: "system",
    modelDirectory: undefined, // Use default (userData/models)
    huggingFaceToken: undefined, // User's HuggingFace token
  },
  privacy: {
    // No settings needed - privacy is built-in by design
  },
  webSearch: {
    enabled: false,
    maxResults: 5,
    cacheEnabled: true,
    cacheTTL: 1440, // 24 hours in minutes
    provider: "duckduckgo",
    showReasoning: false, // Hidden by default for cleaner responses
  },
  mcp: {
    enabled: true,
    mode: "ask",
    allowedTools: [...FILESYSTEM_TOOLS],
    auditLogRetentionDays: 30,
    maxToolCallsPerTurn: 5,
    maxToolRounds: 20,
  },
};
