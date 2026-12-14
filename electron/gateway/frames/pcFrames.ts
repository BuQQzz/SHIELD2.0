/** Frames the PC sends to the phone */

import type {
  ChatSummary,
  ErrorCode,
  Message,
  ModelInfo,
  PermissionMode,
  PhonePlan,
  ProjectSummary,
  SettingsValues,
  Stats,
  ToolSummary,
} from "../protocol.js";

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
