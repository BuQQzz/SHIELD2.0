/**
 * The phone gateway: a WebSocket server the SHIELD Android app connects to.
 * Off until the user turns it on. llama-server stays on 127.0.0.1; only this
 * listens on the network, and it answers only the home network, Tailscale
 * and this PC (network.ts). Every frame is checked against
 * protocol/schema/v0.json.
 *
 * Chats are read straight from storage here. Turns, approvals, model and
 * permission changes go to the renderer, which runs the same chat loop as
 * the desktop composer and sends turn frames back (GatewayHost.toRenderer).
 */
import http from "http";
import crypto from "crypto";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../../protocol/schema/v0.json";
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
} from "./protocol";
import { PROTOCOL_VERSION } from "./protocol";
import { isAllowedRemote } from "./network";
import type { PairedDevice, PairingStore } from "./pairing";

interface LiveTurn {
  turnId: string;
  text: string;
  tools: Map<string, Extract<PcFrame, { type: "turn.tool" }>>;
  /** The approval waiting for an answer, if any */
  approval?: Extract<PcFrame, { type: "turn.approval" }>;
  /** Approvals answered during this turn, so a phone that missed it can close its card */
  closed: Extract<PcFrame, { type: "turn.approval.closed" }>[];
}

const newLive = (turnId: string): LiveTurn => ({
  turnId,
  text: "",
  tools: new Map(),
  closed: [],
});

const HELLO_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 20_000;
const MISSED_PONGS_ALLOWED = 3;
const MAX_FRAME_BYTES = 512 * 1024;

/** Frames the renderer handles; the rest are answered here */
const RENDERER_TYPES = new Set<PhoneFrame["type"]>([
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

interface Client {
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

export class GatewayServer {
  private http?: http.Server;
  private wss?: WebSocketServer;
  private clients = new Map<string, Client>();
  private heartbeat?: NodeJS.Timeout;
  private lastError?: string;
  private state: RendererState = { model: { state: "none" } };
  /**
   * The running turn as the phones have seen it: its reply text, tool
   * steps and approvals, resent to a phone that reconnects mid-turn so it
   * has what it missed while away.
   */
  private live?: LiveTurn;
  private readonly validate;

  constructor(private readonly host: GatewayHost) {
    const ajv = new Ajv2020({
      allErrors: false,
      strict: true,
      strictRequired: false,
    });
    addFormats(ajv);
    this.validate = ajv.compile(schema);
  }

  private log(message: string): void {
    (this.host.log ?? console.log)(`[gateway] ${message}`);
  }

  get running(): boolean {
    return Boolean(this.wss);
  }

  async start(port: number): Promise<void> {
    if (this.wss) return;
    this.lastError = undefined;
    const server = http.createServer((_req, res) => {
      res.writeHead(426, { "Content-Type": "text/plain" });
      res.end("SHIELD phone gateway: connect with the SHIELD app.");
    });
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_FRAME_BYTES,
    });
    server.on("upgrade", (req, socket, head) => {
      const remote = req.socket.remoteAddress;
      if (!isAllowedRemote(remote) || req.url?.split("?")[0] !== "/v0") {
        this.log(`refused ${remote ?? "?"} ${req.url ?? ""}`);
        socket.destroy();
        return;
      }
      this.log(`connection from ${remote}`);
      wss.handleUpgrade(req, socket, head, (ws) =>
        this.accept(ws, remote ?? "?")
      );
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "0.0.0.0", () => {
        server.off("error", reject);
        resolve();
      });
    }).catch((error: NodeJS.ErrnoException) => {
      this.lastError =
        error.code === "EADDRINUSE"
          ? `Port ${port} is in use by another program.`
          : error.message;
      throw error;
    });
    this.http = server;
    this.wss = wss;
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS);
    this.log(`listening on ${port}`);
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    for (const c of this.clients.values())
      c.socket.close(1001, "SHIELD gateway turned off");
    this.clients.clear();
    const wss = this.wss;
    const server = this.http;
    this.wss = undefined;
    this.http = undefined;
    await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  }

  status(port: number): GatewayStatus {
    return {
      running: this.running,
      port,
      ...(this.lastError ? { error: this.lastError } : {}),
      connected: [...this.clients.values()]
        .filter((c) => c.device)
        .map((c) => ({
          deviceId: c.device!.id,
          name: c.device!.name,
          remote: c.remote,
        })),
    };
  }

  /** Closes a revoked phone's connections */
  disconnectDevice(deviceId: string): void {
    for (const c of this.clients.values()) {
      if (c.device?.id === deviceId) {
        this.sendTo(c, {
          type: "error",
          code: "unauthorized",
          message: "This phone was unpaired on the desktop.",
        });
        c.socket.close(4001, "unpaired");
      }
    }
  }

  // ── Connections ─────────────────────────────────────────────────────────

  private accept(socket: WebSocket, remote: string): void {
    const client: Client = {
      id: crypto.randomUUID(),
      socket,
      missedPongs: 0,
      remote,
    };
    this.clients.set(client.id, client);
    const helloTimer = setTimeout(() => {
      if (!client.device) socket.close(4000, "no hello");
    }, HELLO_TIMEOUT_MS);
    socket.on("message", (data, isBinary) => {
      if (isBinary) return void socket.close(1003, "text frames only");
      this.onMessage(client, data);
    });
    socket.on("close", () => {
      clearTimeout(helloTimer);
      this.clients.delete(client.id);
      if (client.device) this.log(`${client.device.name} disconnected`);
    });
    socket.on("error", (error) => this.log(`socket error: ${error.message}`));
  }

  private onMessage(client: Client, data: RawData): void {
    let frame: unknown;
    try {
      frame = JSON.parse(data.toString());
    } catch {
      return this.fail(client, "bad_request", "That wasn't valid JSON.");
    }
    if (!this.validate(frame)) {
      const requestId = (frame as { requestId?: unknown })?.requestId;
      const t = (frame as { type?: unknown })?.type;
      if (
        t === "hello" &&
        (frame as { protocol?: unknown }).protocol !== PROTOCOL_VERSION
      ) {
        this.fail(
          client,
          "unsupported_protocol",
          "Update SHIELD on the phone or the desktop: their versions don't match."
        );
        return void client.socket.close(4002, "unsupported protocol");
      }
      return this.fail(
        client,
        "bad_request",
        `Not a valid ${typeof t === "string" ? t : "frame"}.`,
        typeof requestId === "string" ? requestId : undefined
      );
    }
    const f = frame as PhoneFrame;
    if (!client.device) {
      if (f.type === "auth") return this.onAuth(client, f);
      if (f.type !== "hello")
        return void client.socket.close(4000, "hello first");
      return this.onHello(client, f);
    }
    void this.route(client, f);
  }

  /** The phone checks this is its PC before it sends its token */
  private onAuth(
    client: Client,
    auth: Extract<PhoneFrame, { type: "auth" }>
  ): void {
    const proof = this.host.store.proof(auth.keyId, auth.nonce);
    if (!proof) {
      this.log(`${client.remote} asked for an unknown key`);
      this.fail(
        client,
        "unauthorized",
        "This phone isn't paired. Pair it from SHIELD on the desktop: Settings, Phone."
      );
      client.socket.close(4001, "unauthorized");
      return;
    }
    this.sendTo(client, { type: "auth.proof", proof });
  }

  private onHello(
    client: Client,
    hello: Extract<PhoneFrame, { type: "hello" }>
  ): void {
    const device = this.host.store.authenticate(hello.token, hello.device.name);
    if (!device) {
      this.fail(
        client,
        "unauthorized",
        "This phone isn't paired. Pair it from SHIELD on the desktop: Settings, Phone."
      );
      client.socket.close(4001, "unauthorized");
      return;
    }
    client.device = device;
    this.log(`${device.name} connected from ${client.remote}`);
    const config = this.host.store.get();
    this.sendTo(client, {
      type: "welcome",
      protocol: PROTOCOL_VERSION,
      pc: {
        name: this.host.pcName,
        appVersion: this.host.appVersion,
        wakeMacs: this.host.wakeMacs(),
        ...(this.host.addresses ? { addresses: this.host.addresses() } : {}),
        ...(this.host.listProjects && this.host.browseFolders
          ? { code: true }
          : {}),
      },
      settings: this.settings(config.syncChats),
      model: this.state.model,
      ...(this.state.activeTurn ? { activeTurn: this.state.activeTurn } : {}),
    });
    this.catchUp(client);
  }

  /** A phone back mid-turn gets the reply so far, replacing what it has */
  private catchUp(client: Client): void {
    const live = this.live;
    if (!live || live.turnId !== this.state.activeTurn?.turnId) return;
    for (const tool of live.tools.values()) this.sendTo(client, tool);
    for (const closed of live.closed) this.sendTo(client, closed);
    if (live.approval) this.sendTo(client, live.approval);
    if (live.text)
      this.sendTo(client, {
        type: "turn.token",
        turnId: live.turnId,
        seq: 0,
        text: live.text,
        reset: true,
      });
  }

  /** Follows the running turn's text and tools as they go out */
  private track(frame: PcFrame): void {
    switch (frame.type) {
      // The running turn follows its own frames: the renderer's state about
      // it comes in a separate message, and a phone welcomed in between
      // would be told about a turn that hasn't started or has already ended
      case "turn.started":
        this.live = newLive(frame.turnId);
        this.state.activeTurn = {
          chatId: frame.chatId,
          turnId: frame.turnId,
        };
        return;
      case "turn.token":
        if (this.live?.turnId !== frame.turnId)
          this.live = newLive(frame.turnId);
        this.live.text = frame.reset ? frame.text : this.live.text + frame.text;
        return;
      case "turn.tool":
        if (this.live?.turnId === frame.turnId)
          this.live.tools.set(frame.tool.toolCallId, frame);
        return;
      case "turn.approval":
        if (this.live?.turnId !== frame.turnId)
          this.live = newLive(frame.turnId);
        this.live.approval = frame;
        return;
      case "turn.approval.closed":
        if (!this.live) return;
        if (this.live.approval?.approvalId === frame.approvalId)
          this.live.approval = undefined;
        this.live.closed.push(frame);
        return;
      case "turn.ended":
        if (this.live?.turnId === frame.turnId) this.live = undefined;
        if (this.state.activeTurn?.turnId === frame.turnId)
          delete this.state.activeTurn;
        return;
    }
  }

  private settings(syncChats: boolean): SettingsValues {
    return {
      syncChats,
      ...(this.state.permissionMode
        ? { permissionMode: this.state.permissionMode }
        : {}),
    };
  }

  private async route(client: Client, f: PhoneFrame): Promise<void> {
    switch (f.type) {
      case "hello":
        return; // already paired on this socket
      case "ping":
        return this.sendTo(client, {
          type: "pong",
          ...(f.requestId ? { requestId: f.requestId } : {}),
        });
      case "pong":
        client.missedPongs = 0;
        return;
      case "chats.list":
        return this.sendTo(
          client,
          await this.safely(f.requestId, () =>
            this.host.listChats(f, this.host.store.get().syncChats)
          )
        );
      case "chat.get":
        return this.sendTo(
          client,
          await this.safely(f.requestId, () => this.host.getChat(f))
        );
      case "projects.list":
      case "folders.browse": {
        const { listProjects, browseFolders } = this.host;
        if (!listProjects || !browseFolders)
          return this.fail(
            client,
            "bad_request",
            "Update SHIELD on the PC to use Code from the phone.",
            f.requestId
          );
        return this.sendTo(
          client,
          await this.safely(f.requestId, () =>
            f.type === "projects.list"
              ? listProjects(f.requestId)
              : browseFolders(f)
          )
        );
      }
      case "pair.invite": {
        const invite = await this.host.createInvite?.().catch(() => undefined);
        if (!invite || "error" in invite) {
          return this.fail(
            client,
            "internal",
            invite?.error ??
              "SHIELD on the desktop couldn't make a pairing code.",
            f.requestId
          );
        }
        this.log(
          `${client.device?.name ?? "A phone"} made a code to pair another device`
        );
        return this.sendTo(client, {
          type: "pair.code",
          requestId: f.requestId,
          uri: invite.uri,
          qr: invite.qr,
          expiresAt: new Date(invite.expiresAt).toISOString(),
        });
      }
      case "settings.set": {
        const { syncChats, permissionMode } = f.values;
        let config = this.host.store.get();
        if (syncChats !== undefined)
          config = this.host.store.update({ syncChats });
        if (permissionMode !== undefined) {
          if (!this.host.toRenderer(f, client.id)) {
            return this.fail(
              client,
              "desktop_window_closed",
              "Open SHIELD on the desktop to change this.",
              f.requestId
            );
          }
          // The renderer confirms with a state push; answer with the value it will take
          this.state.permissionMode = permissionMode;
        }
        const settings = this.settings(config.syncChats);
        this.sendTo(client, {
          type: "settings",
          requestId: f.requestId,
          values: settings,
        });
        this.broadcast({ type: "settings", values: settings }, client.id);
        return;
      }
      default:
        if (RENDERER_TYPES.has(f.type) && !this.host.toRenderer(f, client.id)) {
          const requestId = "requestId" in f ? f.requestId : undefined;
          return this.fail(
            client,
            "desktop_window_closed",
            "SHIELD's window is closed on the desktop. Open it to chat.",
            requestId
          );
        }
    }
  }

  private async safely(
    requestId: string,
    run: () => Promise<PcFrame>
  ): Promise<PcFrame> {
    try {
      return await run();
    } catch (error) {
      this.log(
        `request failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return {
        type: "error",
        requestId,
        code: "internal",
        message: "Something went wrong on the desktop.",
      };
    }
  }

  private beat(): void {
    for (const c of this.clients.values()) {
      if (!c.device) continue;
      if (c.missedPongs >= MISSED_PONGS_ALLOWED) {
        this.log(`${c.device.name} stopped answering`);
        c.socket.terminate();
        continue;
      }
      c.missedPongs++;
      this.sendTo(c, { type: "ping" });
    }
  }

  // ── Sending ─────────────────────────────────────────────────────────────

  private fail(
    client: Client,
    code: ErrorCode,
    message: string,
    requestId?: string
  ): void {
    this.sendTo(client, {
      type: "error",
      code,
      message,
      ...(requestId ? { requestId } : {}),
    });
  }

  private sendTo(client: Client, frame: Frame): void {
    if (client.socket.readyState !== WebSocket.OPEN) return;
    const type = frame.type;
    if (!this.validate(frame)) {
      // A bug on this side; send it anyway so the phone isn't left waiting
      this.log(
        `outgoing ${type} doesn't match the schema: ${JSON.stringify(this.validate.errors?.[0])}`
      );
    }
    client.socket.send(JSON.stringify(frame));
  }

  /** To every paired phone, or one connection */
  send(frame: PcFrame, connectionId?: string): void {
    this.track(frame);
    if (connectionId) {
      const c = this.clients.get(connectionId);
      if (c?.device) this.sendTo(c, frame);
      return;
    }
    this.broadcast(frame);
  }

  private broadcast(frame: PcFrame, exceptId?: string): void {
    for (const c of this.clients.values()) {
      if (c.device && c.id !== exceptId) this.sendTo(c, frame);
    }
  }

  /** The renderer's latest model, permission mode and running turn */
  setRendererState(change: Partial<RendererState>): void {
    const before = this.state;
    this.state = { ...this.state, ...change };
    if ("activeTurn" in change && !change.activeTurn)
      delete this.state.activeTurn;
    if (
      change.permissionMode &&
      change.permissionMode !== before.permissionMode
    ) {
      this.broadcast({
        type: "settings",
        values: this.settings(this.host.store.get().syncChats),
      });
    }
    if (
      change.model &&
      JSON.stringify(change.model) !== JSON.stringify(before.model)
    ) {
      this.broadcast({ type: "model.status", ...change.model });
    }
  }
}
