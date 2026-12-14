/** The gateway's types, limits, and what the server's helpers offer the code it calls */

import { WebSocket } from "ws";
import type {
  ChatGet,
  ChatsList,
  ErrorCode,
  FoldersBrowse,
  Frame,
  ModelState,
  PcFrame,
  PermissionMode,
  PhoneFrame,
  SettingsValues,
} from "../protocol";
import type { PairedDevice, PairingStore } from "../pairing";

export const HELLO_TIMEOUT_MS = 5_000;
export const HEARTBEAT_MS = 20_000;
export const MISSED_PONGS_ALLOWED = 3;
export const MAX_FRAME_BYTES = 512 * 1024;

/** Frames the renderer handles; the rest are answered here */
export const RENDERER_TYPES = new Set<PhoneFrame["type"]>([
  "chat.send",
  "turn.stop",
  "approval.answer",
  "model.list",
  "model.load",
  "chat.mode.set",
]);

export interface RendererState {
  model: ModelState;
  permissionMode?: PermissionMode;
  activeTurn?: { chatId: string; turnId: string };
}

export interface GatewayHost {
  store: PairingStore;
  pcName: string;
  appVersion: string;
  wakeMacs: () => string[];
  /** This PC's addresses now, best first, sent in welcome */
  addresses?: () => { lan: string[]; tailscale: string[] };
  /** Hands a frame to the renderer; false when no window is open */
  toRenderer: (frame: PhoneFrame, connectionId: string) => boolean;
  listChats: (req: ChatsList, syncChats: boolean) => Promise<PcFrame>;
  getChat: (req: ChatGet) => Promise<PcFrame>;
  /** Projects and folder browsing for code sessions; a host without them has no Code */
  listProjects?: (requestId: string) => Promise<PcFrame>;
  browseFolders?: (req: FoldersBrowse) => Promise<PcFrame>;
  /** A one-time pairing link and QR code, for a paired phone to show another device */
  createInvite?: () => Promise<
    { uri: string; qr: string; expiresAt: number } | { error: string }
  >;
  log?: (message: string) => void;
}

export interface Client {
  id: string;
  socket: WebSocket;
  device?: PairedDevice;
  missedPongs: number;
  remote: string;
}

export interface GatewayStatus {
  running: boolean;
  port: number;
  error?: string;
  connected: { deviceId: string; name: string; remote: string }[];
}

/** The server's own helpers, for the handshake and the frame routing */
export interface ServerContext {
  readonly host: GatewayHost;
  /** The renderer's latest state; the routing may set the permission mode */
  state(): RendererState;
  sendTo(client: Client, frame: Frame): void;
  fail(
    client: Client,
    code: ErrorCode,
    message: string,
    requestId?: string
  ): void;
  broadcast(frame: PcFrame, exceptId?: string): void;
  settings(syncChats: boolean): SettingsValues;
  catchUp(client: Client): void;
  log(message: string): void;
}
