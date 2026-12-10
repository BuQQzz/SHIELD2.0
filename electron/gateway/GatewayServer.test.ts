import { afterEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { WebSocket } from "ws";
import { GatewayServer } from "./GatewayServer";
import { PairingStore } from "./pairing";
import type { PcFrame, PhoneFrame } from "./protocol";

const PORT = 18765 + Math.floor(Math.random() * 1000);
let server: GatewayServer | undefined;
const dirs: string[] = [];

afterEach(async () => {
  await server?.stop();
  server = undefined;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup(rendererOpen = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-gw-"));
  dirs.push(dir);
  const store = new PairingStore(path.join(dir, "gw.json"));
  const toRenderer: { frame: PhoneFrame; connectionId: string }[] = [];
  server = new GatewayServer({
    store,
    pcName: "TEST-PC",
    appVersion: "0.4.1",
    wakeMacs: () => ["AA:BB:CC:DD:EE:FF"],
    toRenderer: (frame, connectionId) => {
      if (!rendererOpen) return false;
      toRenderer.push({ frame, connectionId });
      return true;
    },
    listChats: async (req) => ({ type: "chats", requestId: req.requestId, items: [] }),
    getChat: async (req) => ({ type: "error", requestId: req.requestId, code: "not_found", message: "gone" }),
    log: () => {},
  });
  return { store, toRenderer, server };
}

async function connect(): Promise<{ ws: WebSocket; next: () => Promise<PcFrame>; closed: Promise<number> }> {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/v0`);
  const queue: PcFrame[] = [];
  const waiters: ((f: PcFrame) => void)[] = [];
  ws.on("message", (d) => {
    const f = JSON.parse(d.toString()) as PcFrame;
    const w = waiters.shift();
    if (w) w(f);
    else queue.push(f);
  });
  const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
  await new Promise((r, j) => {
    ws.once("open", r);
    ws.once("error", j);
  });
  return {
    ws,
    closed,
    next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiters.push(r))),
  };
}

const hello = (token: string) =>
  JSON.stringify({ type: "hello", protocol: 0, token, device: { name: "Pixel", appVersion: "0.1.0" } });

describe("GatewayServer", () => {
  it("welcomes a paired phone and answers ping", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    const welcome = await c.next();
    expect(welcome).toMatchObject({ type: "welcome", protocol: 0, pc: { name: "TEST-PC", wakeMacs: ["AA:BB:CC:DD:EE:FF"] }, model: { state: "none" } });
    c.ws.send(JSON.stringify({ type: "ping", requestId: "p1" }));
    expect(await c.next()).toEqual({ type: "pong", requestId: "p1" });
    expect(server.status(PORT).connected).toHaveLength(1);
    c.ws.close();
  });

  it("refuses an unknown token and closes", async () => {
    const { server } = setup();
    await server.start(PORT);
    const c = await connect();
    c.ws.send(hello("x".repeat(43)));
    expect(await c.next()).toMatchObject({ type: "error", code: "unauthorized" });
    expect(await c.closed).toBe(4001);
  });

  it("forwards a chat to the renderer, or says the window is closed", async () => {
    const open = setup();
    await open.server.start(PORT);
    const { token } = open.store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    await c.next();
    const send = { type: "chat.send", requestId: "r1", clientMessageId: "m1", text: "hi" };
    c.ws.send(JSON.stringify(send));
    await new Promise((r) => setTimeout(r, 100));
    expect(open.toRenderer[0]?.frame).toEqual(send);
    // A turn frame from the renderer reaches the phone
    open.server.send({ type: "turn.token", turnId: "t1", seq: 0, text: "Hello" });
    expect(await c.next()).toEqual({ type: "turn.token", turnId: "t1", seq: 0, text: "Hello" });
    c.ws.close();
    await open.server.stop();

    const closed = setup(false);
    await closed.server.start(PORT);
    const t2 = closed.store.createPairingToken().token;
    const c2 = await connect();
    c2.ws.send(hello(t2));
    await c2.next();
    c2.ws.send(JSON.stringify(send));
    expect(await c2.next()).toMatchObject({ type: "error", code: "desktop_window_closed", requestId: "r1" });
    c2.ws.close();
  });

  it("rejects a malformed frame with the request id", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    await c.next();
    c.ws.send(JSON.stringify({ type: "chat.send", requestId: "r9" }));
    expect(await c.next()).toMatchObject({ type: "error", code: "bad_request", requestId: "r9" });
    c.ws.close();
  });

  it("drops a revoked phone", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    await c.next();
    const id = store.get().devices[0]!.id;
    store.revoke(id);
    server.disconnectDevice(id);
    expect(await c.next()).toMatchObject({ type: "error", code: "unauthorized" });
    expect(await c.closed).toBe(4001);
  });
});
