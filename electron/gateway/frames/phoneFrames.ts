/** Frames the phone sends to the PC */

import type { ChatKind, PermissionMode, SettingsValues } from "../protocol.js";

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
