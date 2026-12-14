/** What runAgent is given */

import type { ToolCallRequest } from "../../handlers/mcpToolHandler";
import type { MCPToolResult } from "../../types/electron";
import type { ToolDefinition } from "../../types/prompts";
import type { RoleSpec } from "../roles";
import type { AgentEvent } from "../events";
import type { TeamRun } from "../team";
import type { AgentRole, StoredHandoff } from "../types";

export interface AgentRunDeps {
  /** `tools`: sent natively, for a model with native calls (else empty) */
  openSession(systemPrompt: string, tools?: ToolDefinition[]): Promise<string>;
  /** `thinking: false` asks a thinking model to answer without thought */
  chat(
    sessionId: string,
    message: string,
    options?: { thinking?: boolean }
  ): Promise<string>;
  /** Tokens the session's last request used, and the window */
  contextOf(sessionId: string): Promise<{ used: number; size: number }>;
  closeSession(sessionId: string): Promise<void>;
  /** Runs a call through the app's permission policy and tools */
  execute(
    call: ToolCallRequest,
    context?: { role: AgentRole; runId?: string }
  ): Promise<MCPToolResult>;
  /** The system prompt for a role: its text plus the tools it may use */
  buildPrompt(spec: RoleSpec): string;
  /** The role's tools as native definitions; empty for the text form */
  nativeToolsFor?(spec: RoleSpec): ToolDefinition[];
  workspaceFolder?: string;
  /** Reads a file as it is now, for an edit that missed (closestLines.ts) */
  readFile?: (path: string) => Promise<string | null>;
  isStopped?: () => boolean;
  /**
   * The user skipped this agent's step in the stuck bar: it ends with what
   * it has, like Stop, and the orchestrator goes on (rescue.ts)
   */
  isSkipped?: () => boolean;
  /** What the user sent while the team worked, emptied (handlers/steer.ts) */
  takeSteer?: () => string[];
  /** Share of the window at which an agent must hand over; default 70% */
  checkpointAt?: number;
  /** One line per step, for the user to see what the agent is doing */
  onProgress?: (line: string) => void;
  /** Everything the run does, for the Team panel */
  onEvent?: (event: AgentEvent) => void;
}

export interface AgentRunInput {
  role: AgentRole;
  task: string;
  /** What the user sees for the task (delegate's title) */
  title?: string;
  /** The hand-off of an earlier PARTIAL run to carry on from */
  continueFrom?: StoredHandoff;
  team: TeamRun;
}
