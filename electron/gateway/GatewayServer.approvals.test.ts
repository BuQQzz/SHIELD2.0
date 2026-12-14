import { afterEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { WebSocket } from "ws";
import { GatewayServer } from "./GatewayServer";
import { PairingStore } from "./pairing";
import type { PcFrame, PhoneFrame } from "./protocol";

const PORT = 21765 + Math.floor(Math.random() * 1000);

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

const approval = (approvalId: string) =>
  ({
    type: "turn.approval",
    turnId: "t1",
    approvalId,
    toolCallId: "tc1",
    kind: "command",
    title: "Run a command",
    detail: "rm build/out.txt",
  }) as const;

const started = () =>
  ({
    type: "turn.started",
    requestId: "r1",
    chatId: "chat1",
    turnId: "t1",
    userMessageId: "u1",
    assistantMessageId: "a1",
  }) as const;

afterEach(async () => {
  await server?.stop();
  server = undefined;
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

describe("GatewayServer", () => {
  it("asks every phone to approve, passes the answer on and closes the card everywhere", async () => {
    const { store, server, toRenderer } = setup();
    await server.start(PORT);
    const a = await connect();
    a.ws.send(hello(store.createPairingToken().token));
    await a.next();
    const b = await connect();
    b.ws.send(hello(store.createPairingToken().token));
    await b.next();

    server.send(approval("a_1"));
    expect(await a.next()).toEqual(approval("a_1"));
    expect(await b.next()).toEqual(approval("a_1"));

    const answer = {
      type: "approval.answer",
      approvalId: "a_1",
      decision: "allow_once",
    };
    a.ws.send(JSON.stringify(answer));
    await new Promise((r) => setTimeout(r, 100));
    expect(toRenderer.map((t) => t.frame)).toEqual([answer]);

    const closed = {
      type: "turn.approval.closed",
      approvalId: "a_1",
      decision: "allow_once",
      by: "phone",
    } as const;
    server.send(closed);
    expect(await a.next()).toEqual(closed);
    expect(await b.next()).toEqual(closed);
    a.ws.close();
    b.ws.close();
  });

  it("gives a phone back mid-turn the approvals it missed", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    server.setRendererState({ activeTurn: { chatId: "chat1", turnId: "t1" } });
    server.send(started());

    // Nobody connected: an approval is asked, then answered on the desktop,
    // then a second one is asked. Nothing throws or waits on the phone.
    server.send(approval("a_1"));
    server.send({
      type: "turn.approval.closed",
      approvalId: "a_1",
      decision: "deny",
      by: "desktop",
    });
    server.send(approval("a_2"));

    const back = await connect();
    back.ws.send(hello(token));
    expect(await back.next()).toMatchObject({ type: "welcome" });
    // The closed one first, so a card the phone still shows goes away, then the open one
    expect(await back.next()).toEqual({
      type: "turn.approval.closed",
      approvalId: "a_1",
      decision: "deny",
      by: "desktop",
    });
    expect(await back.next()).toEqual(approval("a_2"));
    back.ws.close();

    // Answered: a phone back after that gets only the closing
    server.send({
      type: "turn.approval.closed",
      approvalId: "a_2",
      decision: "allow_once",
      by: "desktop",
    });
    const again = await connect();
    again.ws.send(hello(token));
    await again.next();
    expect(await again.next()).toMatchObject({ approvalId: "a_1" });
    expect(await again.next()).toMatchObject({
      type: "turn.approval.closed",
      approvalId: "a_2",
    });
    again.ws.send(JSON.stringify({ type: "ping", requestId: "p" }));
    expect(await again.next()).toEqual({ type: "pong", requestId: "p" });
    again.ws.close();

    // A new turn starts clean
    server.send({ type: "turn.ended", turnId: "t1", outcome: "done" });
    server.setRendererState({ activeTurn: { chatId: "chat1", turnId: "t2" } });
    server.send({ ...started(), turnId: "t2", requestId: "r2" });
    const fresh = await connect();
    fresh.ws.send(hello(token));
    await fresh.next();
    fresh.ws.send(JSON.stringify({ type: "ping", requestId: "p" }));
    expect(await fresh.next()).toEqual({ type: "pong", requestId: "p" });
    fresh.ws.close();
  });
});
