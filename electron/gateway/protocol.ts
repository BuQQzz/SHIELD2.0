/**
 * SHIELD phone protocol v0: the frames between the Android app and the
 * desktop gateway. Hand-written to match protocol/schema/v0.json, which is
 * the source of truth; protocol.test.ts checks the shared examples against
 * both. Change the schema, these types and the Kotlin types together.
 * The frames each side sends are in frames/phoneFrames.ts and frames/pcFrames.ts.
 */

import type {
  ApprovalAnswer,
  Auth,
  ChatGet,
  ChatModeSet,
  ChatSend,
  ChatsList,
  FoldersBrowse,
  Hello,
  ModelList,
  ModelLoad,
  PairInvite,
  Ping,
  ProjectsList,
  SettingsSet,
  TurnStop,
} from "./frames/phoneFrames.js";

import type {
  AuthProof,
  Chat,
  ChatMode,
  Chats,
  ErrorFrame,
  Folders,
  ModelStatus,
  Models,
  PairCode,
  Pong,
  Projects,
  Settings,
  TurnApproval,
  TurnApprovalClosed,
  TurnEnded,
  TurnStarted,
  TurnStats,
  TurnToken,
  TurnTool,
  Welcome,
} from "./frames/pcFrames.js";

export type {
  ApprovalAnswer,
  Auth,
  ChatGet,
  ChatModeSet,
  ChatSend,
  ChatsList,
  FoldersBrowse,
  Hello,
  ModelList,
  ModelLoad,
  PairInvite,
  Ping,
  ProjectsList,
  SettingsSet,
  TurnStop,
} from "./frames/phoneFrames.js";
export type {
  AuthProof,
  Chat,
  ChatMode,
  Chats,
  ErrorFrame,
  Folders,
  ModelState,
  ModelStatus,
  Models,
  PairCode,
  Pong,
  Projects,
  Settings,
  TurnApproval,
  TurnApprovalClosed,
  TurnEnded,
  TurnStarted,
  TurnStats,
  TurnToken,
  TurnTool,
  Welcome,
} from "./frames/pcFrames.js";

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
