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
/** chat: plain conversation. code: a session in a folder on the PC, with the file tools */
export type ChatKind = "chat" | "code";

export interface ChatSummary {
  id: string;
  title: string;
  /** ISO 8601 with a time zone */
  updatedAt: string;
  origin: ChatOrigin;
  preview?: string;
  pinned?: boolean;
  /** This chat's mode; absent in chats from before per-chat modes (use the default) */
  permissionMode?: PermissionMode;
  /** Absent means chat */
  kind?: ChatKind;
  projectId?: string;
  /** A code session's folder */
  folder?: string;
}

/** A code session's checklist; read-only on the phone */
export interface PhonePlan {
  steps: { step: string; status: "pending" | "in_progress" | "completed" }[];
  note?: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  folder?: string;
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
  /** The mode a new chat starts with; each chat then keeps its own */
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

/** Asks the PC to prove it holds this phone's key before the token is sent */
export interface Auth {
  type: "auth";
  keyId: string;
  nonce: string;
}
export interface Hello {
  type: "hello";
  protocol: 0;
  token: string;
  device: { name: string; appVersion?: string };
}
export interface Ping {
  type: "ping";
  requestId?: string;
}
export interface ChatsList {
  type: "chats.list";
  requestId: string;
  cursor?: string;
  limit?: number;
  query?: string;
  /** Omit for what phones before Code got: chats outside any project */
  kind?: ChatKind;
  projectId?: string;
}
export interface ChatGet {
  type: "chat.get";
  requestId: string;
  chatId: string;
}
export interface ChatSend {
  type: "chat.send";
  requestId: string;
  /** Omit to start a new chat */
  chatId?: string;
  text: string;
  /** Lets a resend after a reconnect run only once */
  clientMessageId: string;
  /** The chat's mode, set before the turn runs */
  permissionMode?: PermissionMode;
  /** With no chatId: code starts a new code session */
  kind?: ChatKind;
  /** A new code session's folder */
  folder?: string;
  /** A new chat or session's project; for code, its folder when folder is omitted */
  projectId?: string;
}
export interface TurnStop {
  type: "turn.stop";
  turnId: string;
}
export interface ApprovalAnswer {
  type: "approval.answer";
  approvalId: string;
  decision: "allow_once" | "deny";
}
export interface ModelList {
  type: "model.list";
  requestId: string;
}
export interface ModelLoad {
  type: "model.load";
  requestId: string;
  modelId: string;
}
export interface SettingsSet {
  type: "settings.set";
  requestId: string;
  values: SettingsValues;
}
/** Changes one chat's mode; answered by chat.mode */
export interface ChatModeSet {
  type: "chat.mode.set";
  requestId: string;
  chatId: string;
  permissionMode: PermissionMode;
}
/** A paired phone asks for a one-time code to pair another device; answered by pair.code */
export interface PairInvite {
  type: "pair.invite";
  requestId: string;
}
/** Answered by projects */
export interface ProjectsList {
  type: "projects.list";
  requestId: string;
}
/** The folders inside path (omit for the starting points); answered by folders */
export interface FoldersBrowse {
  type: "folders.browse";
  requestId: string;
  path?: string;
}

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
  pc: {
    name: string;
    appVersion: string;
    wakeMacs?: string[];
    /** Where the phone can reach this PC now, best first */
    addresses?: { lan?: string[]; tailscale?: string[] };
    /** Lists and starts code sessions */
    code?: boolean;
  };
  settings: SettingsValues;
  model: ModelState;
  activeTurn?: { chatId: string; turnId: string };
}
export interface AuthProof {
  type: "auth.proof";
  proof: string;
}
export interface Pong {
  type: "pong";
  requestId?: string;
}
export interface ErrorFrame {
  type: "error";
  requestId?: string;
  code: ErrorCode;
  message: string;
}
export interface Chats {
  type: "chats";
  requestId: string;
  items: ChatSummary[];
  nextCursor?: string;
}
export interface Chat {
  type: "chat";
  requestId: string;
  chat: ChatSummary;
  messages: Message[];
  plan?: PhonePlan;
}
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
export interface TurnTool {
  type: "turn.tool";
  turnId: string;
  tool: ToolSummary;
}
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
export interface TurnStats {
  type: "turn.stats";
  turnId: string;
  stats: Stats;
}
export interface TurnEnded {
  type: "turn.ended";
  turnId: string;
  outcome: "done" | "stopped" | "failed";
  error?: string;
  stats?: Stats;
  title?: string;
}
export interface Models {
  type: "models";
  requestId: string;
  items: ModelInfo[];
}
export interface Settings {
  type: "settings";
  requestId?: string;
  values: SettingsValues;
}
/** A chat's mode changed, on either device; to every client */
export interface ChatMode {
  type: "chat.mode";
  requestId?: string;
  chatId: string;
  permissionMode: PermissionMode;
}
export interface Projects {
  type: "projects";
  requestId: string;
  items: ProjectSummary[];
}
/** Folders only, never files */
export interface Folders {
  type: "folders";
  requestId: string;
  /** Absent: the starting points */
  path?: string;
  parent?: string;
  items: { name: string; path: string }[];
  truncated?: boolean;
}
/** A one-time pairing link and its QR code (PNG data URL), for another device */
export interface PairCode {
  type: "pair.code";
  requestId: string;
  uri: string;
  qr: string;
  expiresAt: string;
}

export type PhoneFrame =
  | Auth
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
  | ChatModeSet
  | PairInvite
  | ProjectsList
  | FoldersBrowse
  | Pong;

export type PcFrame =
  | AuthProof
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
  | Settings
  | ChatMode
  | PairCode
  | Projects
  | Folders;

export type Frame = PhoneFrame | PcFrame;

/** Every frame type, for exhaustiveness checks against the schema */
export const FRAME_TYPES = [
  "auth",
  "auth.proof",
  "hello",
  "ping",
  "pong",
  "chats.list",
  "chat.get",
  "chat.send",
  "turn.stop",
  "approval.answer",
  "model.list",
  "model.load",
  "settings.set",
  "welcome",
  "error",
  "chats",
  "chat",
  "turn.started",
  "turn.token",
  "turn.tool",
  "turn.approval",
  "turn.approval.closed",
  "turn.stats",
  "turn.ended",
  "models",
  "model.status",
  "settings",
  "chat.mode.set",
  "chat.mode",
  "pair.invite",
  "pair.code",
  "projects.list",
  "projects",
  "folders.browse",
  "folders",
] as const satisfies readonly Frame["type"][];
