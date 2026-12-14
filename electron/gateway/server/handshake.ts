/** The first frames on a socket: the phone checks its PC, then says hello with its token */

import type { PhoneFrame } from "../protocol";
import { PROTOCOL_VERSION } from "../protocol";

import type { Client, ServerContext } from "./serverTypes";

/** The phone checks this is its PC before it sends its token */
export function answerAuth(
  ctx: ServerContext,
  client: Client,
  auth: Extract<PhoneFrame, { type: "auth" }>
): void {
  const proof = ctx.host.store.proof(auth.keyId, auth.nonce);
  if (!proof) {
    ctx.log(`${client.remote} asked for an unknown key`);
    ctx.fail(
      client,
      "unauthorized",
      "This phone isn't paired. Pair it from SHIELD on the desktop: Settings, Phone."
    );
    client.socket.close(4001, "unauthorized");
    return;
  }
  ctx.sendTo(client, { type: "auth.proof", proof });
}

/** A paired phone's hello: welcome it, then catch it up on a running turn */
export function answerHello(
  ctx: ServerContext,
  client: Client,
  hello: Extract<PhoneFrame, { type: "hello" }>
): void {
  const device = ctx.host.store.authenticate(hello.token, hello.device.name);
  if (!device) {
    ctx.fail(
      client,
      "unauthorized",
      "This phone isn't paired. Pair it from SHIELD on the desktop: Settings, Phone."
    );
    client.socket.close(4001, "unauthorized");
    return;
  }
  client.device = device;
  ctx.log(`${device.name} connected from ${client.remote}`);
  const config = ctx.host.store.get();
  ctx.sendTo(client, {
    type: "welcome",
    protocol: PROTOCOL_VERSION,
    pc: {
      name: ctx.host.pcName,
      appVersion: ctx.host.appVersion,
      wakeMacs: ctx.host.wakeMacs(),
      ...(ctx.host.addresses ? { addresses: ctx.host.addresses() } : {}),
      ...(ctx.host.listProjects && ctx.host.browseFolders
        ? { code: true }
        : {}),
    },
    settings: ctx.settings(config.syncChats),
    model: ctx.state().model,
    ...(ctx.state().activeTurn ? { activeTurn: ctx.state().activeTurn } : {}),
  });
  ctx.catchUp(client);
}

/** Says what was wrong with a frame that doesn't match the schema; a phone on another protocol is disconnected */
export function answerInvalid(
  ctx: ServerContext,
  client: Client,
  frame: unknown
): void {
  const requestId = (frame as { requestId?: unknown })?.requestId;
  const t = (frame as { type?: unknown })?.type;
  if (
    t === "hello" &&
    (frame as { protocol?: unknown }).protocol !== PROTOCOL_VERSION
  ) {
    ctx.fail(
      client,
      "unsupported_protocol",
      "Update SHIELD on the phone or the desktop: their versions don't match."
    );
    client.socket.close(4002, "unsupported protocol");
    return;
  }
  ctx.fail(
    client,
    "bad_request",
    `Not a valid ${typeof t === "string" ? t : "frame"}.`,
    typeof requestId === "string" ? requestId : undefined
  );
}
