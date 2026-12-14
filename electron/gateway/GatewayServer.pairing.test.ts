import { afterEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { WebSocket } from "ws";
import { GatewayServer } from "./GatewayServer";
import crypto from "crypto";
import { PairingStore, hashToken, keyId, pcProof } from "./pairing";
import type { PcFrame, PhoneFrame } from "./protocol";

const PORT = 19765 + Math.floor(Math.random() * 1000);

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
});
