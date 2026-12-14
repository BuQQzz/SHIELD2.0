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

function setup(rendererOpen = true, code = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-gw-"));
  dirs.push(dir);
  const store = new PairingStore(path.join(dir, "gw.json"));
  const toRenderer: { frame: PhoneFrame; connectionId: string }[] = [];
  server = new GatewayServer({
    store,
    pcName: "TEST-PC",
    appVersion: "0.4.1",
    wakeMacs: () => ["AA:BB:CC:DD:EE:FF"],
    addresses: () => ({ lan: ["192.168.1.20"], tailscale: ["100.76.33.40"] }),
    toRenderer: (frame, connectionId) => {
      if (!rendererOpen) return false;
      toRenderer.push({ frame, connectionId });
      return true;
    },
    listChats: async (req) => ({
      type: "chats",
      requestId: req.requestId,
      items: [],
    }),
    getChat: async (req) => ({
      type: "error",
      requestId: req.requestId,
      code: "not_found",
      message: "gone",
    }),
    ...(code
      ? {
          listProjects: async (requestId: string) => ({
            type: "projects" as const,
            requestId,
            items: [{ id: "proj-1", name: "site", folder: "C:\\site" }],
          }),
          browseFolders: async (req: { requestId: string; path?: string }) => ({
            type: "folders" as const,
            requestId: req.requestId,
            ...(req.path ? { path: req.path } : {}),
            items: [{ name: "src", path: "C:\\site\\src" }],
          }),
        }
      : {}),
    createInvite: async () => {
      const { token, expiresAt } = store.createPairingToken();
      return {
        uri: `shield://pair?host=192.168.1.20&port=8765&token=${token}`,
        qr: "data:image/png;base64,AAAA",
        expiresAt,
      };
    },
    log: () => {},
  });
  return { store, toRenderer, server };
}

async function connect(): Promise<{
  ws: WebSocket;
  next: () => Promise<PcFrame>;
  closed: Promise<number>;
}> {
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
    next: () =>
      queue.length
        ? Promise.resolve(queue.shift()!)
        : new Promise((r) => waiters.push(r)),
  };
}

const hello = (token: string) =>
  JSON.stringify({
    type: "hello",
    protocol: 0,
    token,
    device: { name: "Pixel", appVersion: "0.1.0" },
  });

afterEach(async () => {
  await server?.stop();
  server = undefined;
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

describe("GatewayServer", () => {
  it("welcomes a paired phone and answers ping", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    const welcome = await c.next();
    expect(welcome).toMatchObject({
      type: "welcome",
      protocol: 0,
      pc: { name: "TEST-PC", wakeMacs: ["AA:BB:CC:DD:EE:FF"] },
      model: { state: "none" },
    });
    c.ws.send(JSON.stringify({ type: "ping", requestId: "p1" }));
    expect(await c.next()).toEqual({ type: "pong", requestId: "p1" });
    expect(server.status(PORT).connected).toHaveLength(1);
    c.ws.close();
  });

  it("lists projects and folders for Code, and says so in welcome", async () => {
    const { store, server, toRenderer } = setup(true, true);
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    expect(await c.next()).toMatchObject({ pc: { code: true } });
    c.ws.send(JSON.stringify({ type: "projects.list", requestId: "r1" }));
    expect(await c.next()).toEqual({
      type: "projects",
      requestId: "r1",
      items: [{ id: "proj-1", name: "site", folder: "C:\\site" }],
    });
    c.ws.send(
      JSON.stringify({
        type: "folders.browse",
        requestId: "r2",
        path: "C:\\site",
      })
    );
    expect(await c.next()).toMatchObject({
      type: "folders",
      requestId: "r2",
      path: "C:\\site",
    });
    // Answered here, never by the renderer
    expect(toRenderer).toHaveLength(0);
    c.ws.close();
  });

  it("tells a phone a desktop without Code can't list projects", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    const welcome = (await c.next()) as { pc: Record<string, unknown> };
    expect(welcome.pc.code).toBeUndefined();
    c.ws.send(JSON.stringify({ type: "projects.list", requestId: "r1" }));
    expect(await c.next()).toMatchObject({
      type: "error",
      requestId: "r1",
      code: "bad_request",
    });
    c.ws.close();
  });

  it("refuses an unknown token and closes", async () => {
    const { server } = setup();
    await server.start(PORT);
    const c = await connect();
    c.ws.send(hello("x".repeat(43)));
    expect(await c.next()).toMatchObject({
      type: "error",
      code: "unauthorized",
    });
    expect(await c.closed).toBe(4001);
  });

  it("forwards a chat to the renderer, or says the window is closed", async () => {
    const open = setup();
    await open.server.start(PORT);
    const { token } = open.store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    await c.next();
    const send = {
      type: "chat.send",
      requestId: "r1",
      clientMessageId: "m1",
      text: "hi",
    };
    c.ws.send(JSON.stringify(send));
    await new Promise((r) => setTimeout(r, 100));
    expect(open.toRenderer[0]?.frame).toEqual(send);
    // A turn frame from the renderer reaches the phone
    open.server.send({
      type: "turn.token",
      turnId: "t1",
      seq: 0,
      text: "Hello",
    });
    expect(await c.next()).toEqual({
      type: "turn.token",
      turnId: "t1",
      seq: 0,
      text: "Hello",
    });
    c.ws.close();
    await open.server.stop();

    const closed = setup(false);
    await closed.server.start(PORT);
    const t2 = closed.store.createPairingToken().token;
    const c2 = await connect();
    c2.ws.send(hello(t2));
    await c2.next();
    c2.ws.send(JSON.stringify(send));
    expect(await c2.next()).toMatchObject({
      type: "error",
      code: "desktop_window_closed",
      requestId: "r1",
    });
    c2.ws.close();
  });
});
