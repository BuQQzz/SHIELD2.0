import { afterEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { WebSocket } from "ws";
import { GatewayServer } from "./GatewayServer";
import crypto from "crypto";
import { PairingStore, hashToken, keyId, pcProof } from "./pairing";
import type { PcFrame, PhoneFrame } from "./protocol";

const PORT = 18765 + Math.floor(Math.random() * 1000);
let server: GatewayServer | undefined;
const dirs: string[] = [];

afterEach(async () => {
  await server?.stop();
  server = undefined;
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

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

  it("forwards a chat's mode change to the renderer and passes its answer on", async () => {
    const { store, server, toRenderer } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    await c.next();
    const set = {
      type: "chat.mode.set",
      requestId: "r1",
      chatId: "c_1",
      permissionMode: "plan",
    };
    c.ws.send(JSON.stringify(set));
    await new Promise((r) => setTimeout(r, 100));
    expect(toRenderer[0]?.frame).toEqual(set);
    server.send({
      type: "chat.mode",
      requestId: "r1",
      chatId: "c_1",
      permissionMode: "plan",
    });
    expect(await c.next()).toEqual({
      type: "chat.mode",
      requestId: "r1",
      chatId: "c_1",
      permissionMode: "plan",
    });
    c.ws.close();
    await server.stop();
  });

  it("gives a paired phone a one-time code that pairs another device on its own key", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const phone = await connect();
    phone.ws.send(hello(token));
    await phone.next();
    phone.ws.send(JSON.stringify({ type: "pair.invite", requestId: "r1" }));
    const code = await phone.next();
    expect(code).toMatchObject({
      type: "pair.code",
      requestId: "r1",
      qr: "data:image/png;base64,AAAA",
    });
    if (code.type !== "pair.code") throw new Error("no code");
    expect(Date.parse(code.expiresAt)).toBeGreaterThan(Date.now());
    const invited = new URL(
      code.uri.replace("shield://", "http://x/")
    ).searchParams.get("token")!;
    expect(invited).not.toBe(token);
    const tablet = await connect();
    tablet.ws.send(hello(invited));
    expect(await tablet.next()).toMatchObject({ type: "welcome" });
    expect(store.get().devices).toHaveLength(2);
    // The code is now that device's key, not a way to pair a third
    const again = await connect();
    again.ws.send(hello(invited));
    expect(await again.next()).toMatchObject({ type: "welcome" });
    expect(store.get().devices).toHaveLength(2);
    phone.ws.close();
    tablet.ws.close();
    again.ws.close();
  });

  it("rejects a malformed frame with the request id", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const c = await connect();
    c.ws.send(hello(token));
    await c.next();
    c.ws.send(JSON.stringify({ type: "chat.send", requestId: "r9" }));
    expect(await c.next()).toMatchObject({
      type: "error",
      code: "bad_request",
      requestId: "r9",
    });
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
    expect(await c.next()).toMatchObject({
      type: "error",
      code: "unauthorized",
    });
    expect(await c.closed).toBe(4001);
  });

  it("proves it holds the phone's key before the phone sends its token", async () => {
    const { store, server } = setup();
    await server.start(PORT);
    const { token } = store.createPairingToken();
    const hash = hashToken(token);
    const nonce = crypto.randomBytes(24).toString("base64url");
    const c = await connect();
    c.ws.send(JSON.stringify({ type: "auth", keyId: keyId(hash), nonce }));
    expect(await c.next()).toEqual({
      type: "auth.proof",
      proof: pcProof(hash, nonce),
    });
    c.ws.send(hello(token));
    expect(await c.next()).toMatchObject({
      type: "welcome",
      pc: { addresses: { lan: ["192.168.1.20"], tailscale: ["100.76.33.40"] } },
    });
    c.ws.close();
  });

  it("refuses auth for a key it doesn't know", async () => {
    const { server } = setup();
    await server.start(PORT);
    const c = await connect();
    c.ws.send(
      JSON.stringify({
        type: "auth",
        keyId: keyId(hashToken("y".repeat(43))),
        nonce: "n".repeat(32),
      })
    );
    expect(await c.next()).toMatchObject({
      type: "error",
      code: "unauthorized",
    });
    expect(await c.closed).toBe(4001);
  });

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
