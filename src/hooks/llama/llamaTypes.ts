/** The chat's messages and the model they are sent to, as the page holds them */

import type {
  GenerationStats,
  MemoryCheck,
  SavedCapsule,
  SearchResult,
} from "../../types/electron";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  truncated?: boolean;
  sources?: SearchResult[];
  reasoning?: string; // AI's step-by-step reasoning (for web search responses)
  thinking?: string; // AI's chain-of-thought analysis (extracted from XML tags)
  isThinking?: boolean; // True while streaming thinking content
  /** Tokens and speed of the reply, shown under assistant messages */
  stats?: GenerationStats;
  /**
   * The model's history was too full before this reply, and its oldest
   * turns were replaced by this summary (the model's copy only). Shown as a
   * step in the reply.
   */
  summary?: string;
  /** That summary as data: a restored chat resumes from it */
  capsule?: SavedCapsule;
  /**
   * Tool calls the model wrote that were never run because the turn hit its
   * tool-round limit, e.g. "write_file C:\p\index.html". Set on the
   * notice shown to the user; the next prompt tells the model about them.
   */
  unrunToolCalls?: string[];
  /**
   * On a notice that ended a turn early (tool-round limit, no progress, a
   * repeated step): the last one in the chat gets a Continue button
   */
  resumable?: boolean;
  /** SHIELD's record under a reply that claims a change never made */
  recordNote?: string;
  /** Sent while the turn ran (handlers/steer.ts) */
  steer?: boolean;
  /**
   * Set when this message is an MCP tool result rather than something the
   * user typed. It is stored with role "user" because that is how the model's
   * chat template expects tool output, but it must not be rendered as if the
   * user wrote it.
   */
  toolResult?: {
    tool: string;
    serverName: string;
    success: boolean;
    /** The file or folder it acted on, for the step's label */
    target?: string;
    /**
     * Plan mode refused to run this. Not a failure - the mode working as
     * intended - so it must not be presented as an error.
     */
    blocked?: boolean;
  };
}

export interface ModelInfo {
  /** Library model id (src/config/models.ts) */
  id: string;
  name: string;
  uri: string;
  contextSize?: number;
  /** A hosted model whose provider takes tool definitions for it */
  nativeToolCalls?: boolean;
}

/** A load held back because the model needs more memory than is free */
export interface MemoryPrompt {
  model: ModelInfo;
  check: MemoryCheck;
}
