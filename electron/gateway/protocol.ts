/**
 * SHIELD phone protocol v0: the frames between the Android app and the
 * desktop gateway. Hand-written to match protocol/schema/v0.json, which is
 * the source of truth; protocol.test.ts checks the shared examples against
 * both. Change the schema, these types and the Kotlin types together.
 */

export const PROTOCOL_VERSION = 0;

export type PermissionMode = "ask" | "auto" | "plan" | "readonly";
export type ChatOrigin = "phone" | "desktop";
export type ToolState = "running" | "done" | "failed" | "denied";

export interface ChatSummary {
  id: string;
  title: string;
  /** ISO 8601 with a time zone */
  updatedAt: string;
  origin: ChatOrigin;
  preview?: string;
  pinned?: boolean;
}

export interface ToolSummary {
  toolCallId: string;
  name: string;
  /** Plain words for the live label, e.g. "Measuring D:\AIMODELS" */
  label: string;
  state: ToolState;
  summary?: string;
  durationMs?: number;
  output?: string;
  outputTruncated?: boolean;
}

export interface Stats {
  tokens: number;
  tokensPerSecond?: number;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  tools?: ToolSummary[];
  stats?: Stats;
}

export interface ModelInfo {
  id: string;
  name: string;
  fitsInGpu?: boolean;
  sizeBytes?: number;
  remote?: boolean;
}

export interface SettingsValues {
  syncChats?: boolean;
  permissionMode?: PermissionMode;
}

export type ErrorCode =
  | "unauthorized"
  | "bad_request"
  | "unsupported_protocol"
  | "not_found"
  | "busy"
  | "no_model"
  | "desktop_window_closed"
  | "internal";

// ── Phone → PC ──────────────────────────────────────────────────────────

export interface Hello {
  type: "hello";
  protocol: 0;
  token: string;
  device: { name: string; appVersion?: string };
}
export interface Ping { type: "ping"; requestId?: string }
export interface ChatsList {
  type: "chats.list";
  requestId: string;
  cursor?: string;
  limit?: number;
  query?: string;
}
export interface ChatGet { type: "chat.get"; requestId: string; chatId: string }
export interface ChatSend {
  type: "chat.send";
  requestId: string;
  /** Omit to start a new chat */
  chatId?: string;
  text: string;
  /** Lets a resend after a reconnect run only once */
  clientMessageId: string;
}
export interface TurnStop { type: "turn.stop"; turnId: string }
export interface ApprovalAnswer {
  type: "approval.answer";
  approvalId: string;
  decision: "allow_once" | "deny";
}
export interface ModelList { type: "model.list"; requestId: string }
export interface ModelLoad { type: "model.load"; requestId: string; modelId: string }
export interface SettingsSet { type: "settings.set"; requestId: string; values: SettingsValues }

// ── PC → phone ──────────────────────────────────────────────────────────

/** What the PC has loaded; inside welcome */
export interface ModelState {
  state: "none" | "loading" | "loaded" | "failed";
  model?: ModelInfo;
  progress?: number;
  error?: string;
}
export interface ModelStatus extends ModelState {
  type: "model.status";
  requestId?: string;
}
export interface Welcome {
  type: "welcome";
  protocol: 0;
  pc: { name: string; appVersion: string; wakeMacs?: string[] };
  settings: SettingsValues;
  model: ModelState;
  activeTurn?: { chatId: string; turnId: string };
}
export interface Pong { type: "pong"; requestId?: string }
export interface ErrorFrame { type: "error"; requestId?: string; code: ErrorCode; message: string }
export interface Chats { type: "chats"; requestId: string; items: ChatSummary[]; nextCursor?: string }
export interface Chat { type: "chat"; requestId: string; chat: ChatSummary; messages: Message[] }
export interface TurnStarted {
  type: "turn.started";
  requestId: string;
  chatId: string;
  turnId: string;
  userMessageId: string;
  assistantMessageId: string;
}
export interface TurnToken {
  type: "turn.token";
  turnId: string;
  seq: number;
  text: string;
  /** True: text replaces the reply so far. Absent: append. */
  reset?: boolean;
}
export interface TurnTool { type: "turn.tool"; turnId: string; tool: ToolSummary }
export interface TurnApproval {
  type: "turn.approval";
  turnId: string;
  approvalId: string;
  toolCallId: string;
  kind: "command" | "write" | "edit" | "delete" | "other";
  title: string;
  detail: string;
  reason?: string;
  warnings?: string[];
  preview?: string;
}
export interface TurnApprovalClosed {
  type: "turn.approval.closed";
  approvalId: string;
  decision: "allow_once" | "deny" | "expired";
  by: "phone" | "desktop" | "system";
}
export interface TurnStats { type: "turn.stats"; turnId: string; stats: Stats }
export interface TurnEnded {
  type: "turn.ended";
  turnId: string;
  outcome: "done" | "stopped" | "failed";
  error?: string;
  stats?: Stats;
  title?: string;
}
export interface Models { type: "models"; requestId: string; items: ModelInfo[] }
export interface Settings { type: "settings"; requestId?: string; values: SettingsValues }

export type PhoneFrame =
  | Hello
  | Ping
  | ChatsList
  | ChatGet
  | ChatSend
  | TurnStop
  | ApprovalAnswer
  | ModelList
  | ModelLoad
  | SettingsSet
  | Pong;

export type PcFrame =
  | Welcome
  | Pong
  | Ping
  | ErrorFrame
  | Chats
  | Chat
  | TurnStarted
  | TurnToken
  | TurnTool
  | TurnApproval
  | TurnApprovalClosed
  | TurnStats
  | TurnEnded
  | Models
  | ModelStatus
  | Settings;

export type Frame = PhoneFrame | PcFrame;

/** Every frame type, for exhaustiveness checks against the schema */
export const FRAME_TYPES = [
  "hello", "ping", "pong", "chats.list", "chat.get", "chat.send", "turn.stop",
  "approval.answer", "model.list", "model.load", "settings.set", "welcome",
  "error", "chats", "chat", "turn.started", "turn.token", "turn.tool",
  "turn.approval", "turn.approval.closed", "turn.stats", "turn.ended",
  "models", "model.status", "settings",
] as const satisfies readonly Frame["type"][];
