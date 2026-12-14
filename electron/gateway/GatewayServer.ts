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
  ErrorCode,
  Frame,
  PcFrame,
  PhoneFrame,
  SettingsValues,
} from "./protocol";
import { isAllowedRemote } from "./network";
import {
  HEARTBEAT_MS,
  HELLO_TIMEOUT_MS,
  MAX_FRAME_BYTES,
  MISSED_PONGS_ALLOWED,
  type Client,
  type GatewayHost,
  type GatewayStatus,
  type RendererState,
  type ServerContext,
} from "./server/serverTypes";
import { catchUpFrames, trackLiveTurn, type LiveTurn } from "./server/liveTurn";
import { answerAuth, answerHello, answerInvalid } from "./server/handshake";
import { routeFrame } from "./server/routeFrame";

export type {
  GatewayHost,
  GatewayStatus,
  RendererState,
} from "./server/serverTypes";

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
  private readonly ctx: ServerContext;

  constructor(private readonly host: GatewayHost) {
    const ajv = new Ajv2020({
      allErrors: false,
      strict: true,
      strictRequired: false,
    });
    addFormats(ajv);
    this.validate = ajv.compile(schema);
    this.ctx = {
      host,
      state: () => this.state,
      sendTo: (client, frame) => this.sendTo(client, frame),
      fail: (client, code, message, requestId) =>
        this.fail(client, code, message, requestId),
      broadcast: (frame, exceptId) => this.broadcast(frame, exceptId),
      settings: (syncChats) => this.settings(syncChats),
      catchUp: (client) => this.catchUp(client),
      log: (message) => this.log(message),
    };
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
    if (!this.validate(frame)) return answerInvalid(this.ctx, client, frame);
    const f = frame as PhoneFrame;
    if (!client.device) {
      if (f.type === "auth") return answerAuth(this.ctx, client, f);
      if (f.type !== "hello")
        return void client.socket.close(4000, "hello first");
      return answerHello(this.ctx, client, f);
    }
    void routeFrame(this.ctx, client, f);
  }

  /** A phone back mid-turn gets the reply so far, replacing what it has */
  private catchUp(client: Client): void {
    for (const frame of catchUpFrames(this.live, this.state))
      this.sendTo(client, frame);
  }

  /** Follows the running turn's text and tools as they go out */
  private track(frame: PcFrame): void {
    this.live = trackLiveTurn(this.live, this.state, frame);
  }

  private settings(syncChats: boolean): SettingsValues {
    return {
      syncChats,
      ...(this.state.permissionMode
        ? { permissionMode: this.state.permissionMode }
        : {}),
    };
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
