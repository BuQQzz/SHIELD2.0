/** The phone bridge's props, its pending and active turns, and small helpers */

import type {
  PermissionMode,
  PhoneFrame,
} from "../../../electron/gateway/protocol";
import type { Message } from "../../hooks/useLlama";
import { TurnTracker, type PendingApproval } from "../turnTracker";

export const FLUSH_MS = 50;
/** How long a send waits for its chat to open and its folder to apply */
export const OPEN_TIMEOUT_MS = 30_000;
/** Remembered clientMessageIds, so a resend after a reconnect runs once */
export const SEEN_MAX = 200;

export interface PhoneBridgeProps {
  messages: Message[];
  streamingContent: string;
  isGenerating: boolean;
  runningTool: { tool: string; target?: string } | null;
  pendingRequest: PendingApproval | null;
  conversation: { id: string; title: string; messageCount: number } | null;
  /** The open conversation can take a message: a code session's folder is in effect */
  folderReady: boolean;
  isModelLoaded: boolean;
  isModelLoading: boolean;
  model: { id: string; name: string; remote?: boolean } | null;
  /** Models the phone can switch to: installed here, plus the loaded one */
  models: PhoneModel[];
  /** Why the last load failed, if it did */
  loadError: string | null;
  /** The desktop is asking whether to load despite low free memory */
  lowMemory: boolean;
  /** Loads a model the phone picked; the phone user already confirmed */
  loadModel: (id: string) => void;
  /** The default a new chat starts with (Settings) */
  permissionMode: PermissionMode;
  /** The open chat's own mode */
  chatMode: { chatId: string; mode: PermissionMode } | null;
  /** Sets a chat's mode and saves it; false when the chat is gone */
  setChatMode: (chatId: string, mode: PermissionMode) => Promise<boolean>;
  /** The composer's send: resolves when the turn is over */
  send: (text: string) => Promise<void>;
  stop: () => Promise<void>;
  approve: () => void;
  deny: () => void;
  openChat: (id: string) => Promise<void>;
  newChat: (projectId?: string) => void;
  /**
   * Opens a new code session in folder, or in the project's folder. Null once
   * it is opening; otherwise why it can't, in plain words.
   */
  newSession: (folder?: string, projectId?: string) => Promise<string | null>;
  markPhoneChat: () => void;
  setPermissionMode: (mode: PermissionMode) => Promise<void>;
}

/** "12.3 GB" as the library writes sizes, in bytes; undefined if unreadable */
export function parseModelSize(size: string | undefined): number | undefined {
  const m = size?.match(/^([\d.]+)\s*GB$/i);
  return m ? Math.round(Number(m[1]) * 1e9) : undefined;
}

export interface PhoneModel {
  id: string;
  name: string;
  sizeBytes?: number;
  remote?: boolean;
}

export interface PendingSend {
  frame: Extract<PhoneFrame, { type: "chat.send" }>;
  connectionId: string;
  /** The chat to send in; "new" waits for a new one to open */
  target: string | { newAfter: string | undefined };
}

export interface ActiveTurn {
  tracker: TurnTracker;
  chatId: string;
  /** Messages in the chat before this turn */
  baseline: number;
  stopRequested: boolean;
}

export const phone = () => window.electronAPI?.phone;

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
