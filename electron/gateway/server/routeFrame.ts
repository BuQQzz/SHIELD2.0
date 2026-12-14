/** Answering a paired phone's frames: here, or by handing them to the renderer */

import type { PcFrame, PhoneFrame } from "../protocol";

import { RENDERER_TYPES, type Client, type ServerContext } from "./serverTypes";

/** Answers a paired phone's frame, or hands it to the renderer */
export async function routeFrame(
  ctx: ServerContext,
  client: Client,
  f: PhoneFrame
): Promise<void> {
  switch (f.type) {
    case "hello":
      return; // already paired on this socket
    case "ping":
      return ctx.sendTo(client, {
        type: "pong",
        ...(f.requestId ? { requestId: f.requestId } : {}),
      });
    case "pong":
      client.missedPongs = 0;
      return;
    case "chats.list":
      return ctx.sendTo(
        client,
        await safely(ctx, f.requestId, () =>
          ctx.host.listChats(f, ctx.host.store.get().syncChats)
        )
      );
    case "chat.get":
      return ctx.sendTo(
        client,
        await safely(ctx, f.requestId, () => ctx.host.getChat(f))
      );
    case "projects.list":
    case "folders.browse": {
      const { listProjects, browseFolders } = ctx.host;
      if (!listProjects || !browseFolders)
        return ctx.fail(
          client,
          "bad_request",
          "Update SHIELD on the PC to use Code from the phone.",
          f.requestId
        );
      return ctx.sendTo(
        client,
        await safely(ctx, f.requestId, () =>
          f.type === "projects.list"
            ? listProjects(f.requestId)
            : browseFolders(f)
        )
      );
    }
    case "pair.invite": {
      const invite = await ctx.host.createInvite?.().catch(() => undefined);
      if (!invite || "error" in invite) {
        return ctx.fail(
          client,
          "internal",
          invite?.error ??
            "SHIELD on the desktop couldn't make a pairing code.",
          f.requestId
        );
      }
      ctx.log(
        `${client.device?.name ?? "A phone"} made a code to pair another device`
      );
      return ctx.sendTo(client, {
        type: "pair.code",
        requestId: f.requestId,
        uri: invite.uri,
        qr: invite.qr,
        expiresAt: new Date(invite.expiresAt).toISOString(),
      });
    }
    case "settings.set": {
      const { syncChats, permissionMode } = f.values;
      let config = ctx.host.store.get();
      if (syncChats !== undefined)
        config = ctx.host.store.update({ syncChats });
      if (permissionMode !== undefined) {
        if (!ctx.host.toRenderer(f, client.id)) {
          return ctx.fail(
            client,
            "desktop_window_closed",
            "Open SHIELD on the desktop to change this.",
            f.requestId
          );
        }
        // The renderer confirms with a state push; answer with the value it will take
        ctx.state().permissionMode = permissionMode;
      }
      const settings = ctx.settings(config.syncChats);
      ctx.sendTo(client, {
        type: "settings",
        requestId: f.requestId,
        values: settings,
      });
      ctx.broadcast({ type: "settings", values: settings }, client.id);
      return;
    }
    default:
      if (RENDERER_TYPES.has(f.type) && !ctx.host.toRenderer(f, client.id)) {
        const requestId = "requestId" in f ? f.requestId : undefined;
        return ctx.fail(
          client,
          "desktop_window_closed",
          "SHIELD's window is closed on the desktop. Open it to chat.",
          requestId
        );
      }
  }
}

/** A request's answer, or an internal error frame when it throws */
async function safely(
  ctx: ServerContext,
  requestId: string,
  run: () => Promise<PcFrame>
): Promise<PcFrame> {
  try {
    return await run();
  } catch (error) {
    ctx.log(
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
