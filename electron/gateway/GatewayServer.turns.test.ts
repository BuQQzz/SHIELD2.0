import { afterEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { WebSocket } from "ws";
import { GatewayServer } from "./GatewayServer";
import { PairingStore } from "./pairing";
import type { PcFrame, PhoneFrame } from "./protocol";

const PORT = 20765 + Math.floor(Math.random() * 1000);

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
  it("gives a phone back mid-turn the reply so far", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const first = await connect();
    first.ws.send(hello(token));
    await first.next();
    first.ws.close();
    const tool = {
      toolCallId: "c1",
      name: "web_search",
      label: "Searching",
      state: "done" as const,
    };
    server.setRendererState({ activeTurn: { chatId: "chat1", turnId: "t1" } });
    server.send({
      type: "turn.started",
      requestId: "r1",
      chatId: "chat1",
      turnId: "t1",
      userMessageId: "u1",
      assistantMessageId: "a1",
    });
    server.send({ type: "turn.tool", turnId: "t1", tool });
    server.send({
      type: "turn.token",
      turnId: "t1",
      seq: 0,
      text: "Here are ",
    });
    server.send({
      type: "turn.token",
      turnId: "t1",
      seq: 1,
      text: "the results",
    });

    const back = await connect();
    back.ws.send(hello(token));
    expect(await back.next()).toMatchObject({
      type: "welcome",
      activeTurn: { turnId: "t1" },
    });
    expect(await back.next()).toEqual({
      type: "turn.tool",
      turnId: "t1",
      tool,
    });
    expect(await back.next()).toEqual({
      type: "turn.token",
      turnId: "t1",
      seq: 0,
      text: "Here are the results",
      reset: true,
    });
    back.ws.close();

    // Once the turn has ended there is nothing to catch up on
    server.send({ type: "turn.ended", turnId: "t1", outcome: "done" });
    server.setRendererState({ activeTurn: undefined });
    const later = await connect();
    later.ws.send(hello(token));
    await later.next();
    later.ws.send(JSON.stringify({ type: "ping", requestId: "p" }));
    expect(await later.next()).toEqual({ type: "pong", requestId: "p" });
    later.ws.close();
  });

  it("tells a phone back between a turn's frames and the renderer's state the turn as it is", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const welcome = async () => {
      const c = await connect();
      c.ws.send(hello(token));
      const w = (await c.next()) as { activeTurn?: unknown };
      c.ws.close();
      return w;
    };

    // Started, before the renderer says a turn is running
    server.send({
      type: "turn.started",
      requestId: "r1",
      chatId: "chat1",
      turnId: "t1",
      userMessageId: "u1",
      assistantMessageId: "a1",
    });
    expect((await welcome()).activeTurn).toEqual({
      chatId: "chat1",
      turnId: "t1",
    });
    server.setRendererState({ activeTurn: { chatId: "chat1", turnId: "t1" } });

    // Ended, before the renderer says nothing is running: a phone told the
    // turn still runs would wait for an end that already went out
    server.send({ type: "turn.ended", turnId: "t1", outcome: "done" });
    expect((await welcome()).activeTurn).toBeUndefined();
    server.setRendererState({ activeTurn: undefined });
    expect((await welcome()).activeTurn).toBeUndefined();
  });

  it("streams a turn to every paired phone, and a reply to one goes only to it", async () => {
    const { store, server, toRenderer } = setup();
    await server.start(PORT);
    const a = await connect();
    a.ws.send(hello(store.createPairingToken().token));
    await a.next();
    const b = await connect();
    b.ws.send(hello(store.createPairingToken().token));
    await b.next();

    const token = {
      type: "turn.token",
      turnId: "t1",
      seq: 0,
      text: "Hi",
    } as const;
    server.send(token);
    expect(await a.next()).toEqual(token);
    expect(await b.next()).toEqual(token);

    // An answer to one phone's request reaches that phone only
    a.ws.send(
      JSON.stringify({
        type: "chat.send",
        requestId: "r1",
        clientMessageId: "m1",
        text: "hi",
      })
    );
    await new Promise((r) => setTimeout(r, 100));
    const aId = toRenderer[0]!.connectionId;
    server.send({ type: "pong", requestId: "only-a" }, aId);
    b.ws.send(JSON.stringify({ type: "ping", requestId: "b" }));
    expect(await b.next()).toEqual({ type: "pong", requestId: "b" });
    expect(await a.next()).toEqual({ type: "pong", requestId: "only-a" });
    a.ws.close();
    b.ws.close();
  });
});
