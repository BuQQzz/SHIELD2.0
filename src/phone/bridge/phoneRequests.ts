/** Answering the phone's requests: sends, stops, approvals, models, modes */

import type {
  ErrorCode,
  PcFrame,
  PhoneFrame,
} from "../../../electron/gateway/protocol";

import {
  SEEN_MAX,
  phone,
  type ActiveTurn,
  type PendingSend,
  type PhoneBridgeProps,
} from "./bridgeTypes";
import type { PhoneLoad } from "./usePhoneModelState";

/** What answering a request needs from the bridge */
export interface RequestContext {
  props: PhoneBridgeProps;
  active: { current: ActiveTurn | null };
  pendingSend: { current: PendingSend | null };
  seen: { current: string[] };
  reply: (frame: PcFrame, connectionId?: string) => void;
  fail: (
    connectionId: string,
    code: ErrorCode,
    message: string,
    requestId?: string
  ) => void;
  hold: (pending: PendingSend) => void;
  run: (pending: PendingSend) => Promise<void>;
  setPhoneLoad: (load: PhoneLoad | null) => void;
}

/** One frame from the phone, answered or acted on */
export async function answerRequest(
  frame: PhoneFrame,
  connectionId: string,
  ctx: RequestContext
): Promise<void> {
  const p = ctx.props;
  switch (frame.type) {
    case "chat.send": {
      if (ctx.seen.current.includes(frame.clientMessageId)) return; // a resend after a reconnect
      if (
        ctx.active.current ||
        ctx.pendingSend.current ||
        p.isGenerating ||
        p.pendingRequest
      ) {
        return ctx.fail(
          connectionId,
          "busy",
          "SHIELD is working on another reply. Try again when it finishes.",
          frame.requestId
        );
      }
      if (!p.isModelLoaded) {
        return ctx.fail(
          connectionId,
          "no_model",
          "No model is loaded on the desktop. Load one first.",
          frame.requestId
        );
      }
      ctx.seen.current = [
        ...ctx.seen.current.slice(-(SEEN_MAX - 1)),
        frame.clientMessageId,
      ];
      const current = p.conversation?.id;
      if (frame.chatId) {
        ctx.hold({ frame, connectionId, target: frame.chatId });
        if (current !== frame.chatId) {
          try {
            await p.openChat(frame.chatId);
          } catch {
            ctx.pendingSend.current = null;
            return ctx.fail(
              connectionId,
              "not_found",
              "That chat isn't on the desktop anymore.",
              frame.requestId
            );
          }
        } else if (p.folderReady) {
          // Already open: the effect won't fire, so start here
          ctx.pendingSend.current = null;
          void ctx.run({ frame, connectionId, target: frame.chatId });
        }
        // Open with its folder still applying: the effect starts it once ready
      } else {
        ctx.hold({ frame, connectionId, target: { newAfter: current } });
        if (frame.kind === "code") {
          const why = await p
            .newSession(frame.folder, frame.projectId)
            .catch(() => "The session didn't start on the desktop.");
          if (why) {
            ctx.pendingSend.current = null;
            return ctx.fail(connectionId, "not_found", why, frame.requestId);
          }
        } else {
          p.newChat(frame.projectId);
        }
      }
      return;
    }
    case "turn.stop": {
      const turn = ctx.active.current;
      if (!turn || turn.tracker.turnId !== frame.turnId) return;
      turn.stopRequested = true;
      await p.stop();
      return;
    }
    case "approval.answer": {
      const turn = ctx.active.current;
      if (
        !turn ||
        turn.tracker.approvalId !== frame.approvalId ||
        !p.pendingRequest
      )
        return;
      turn.tracker.noteDecision(frame.decision, "phone");
      if (frame.decision === "allow_once") p.approve();
      else p.deny();
      return;
    }
    case "model.list": {
      const items = p.models.map((m) => ({
        id: m.id,
        name: m.name,
        ...(m.sizeBytes ? { sizeBytes: m.sizeBytes } : {}),
        ...(m.remote ? { remote: true } : {}),
      }));
      return ctx.reply(
        { type: "models", requestId: frame.requestId, items },
        connectionId
      );
    }
    case "model.load": {
      if (!p.models.some((m) => m.id === frame.modelId)) {
        return ctx.fail(
          connectionId,
          "not_found",
          "That model isn't on the PC anymore.",
          frame.requestId
        );
      }
      if (p.isGenerating || p.isModelLoading || ctx.active.current) {
        return ctx.fail(
          connectionId,
          "busy",
          "The PC is busy. Try again when the reply is done.",
          frame.requestId
        );
      }
      if (p.isModelLoaded && p.model?.id === frame.modelId) {
        return ctx.reply(
          {
            type: "model.status",
            requestId: frame.requestId,
            state: "loaded",
            model: { id: p.model.id, name: p.model.name },
          },
          connectionId
        );
      }
      ctx.setPhoneLoad({
        modelId: frame.modelId,
        requestId: frame.requestId,
        started: false,
      });
      p.loadModel(frame.modelId);
      return;
    }
    case "chat.mode.set": {
      const ok =
        /^[\w.-]+$/.test(frame.chatId) && !frame.chatId.includes("..")
          ? await p
              .setChatMode(frame.chatId, frame.permissionMode)
              .catch(() => false)
          : false;
      if (!ok)
        return ctx.fail(
          connectionId,
          "not_found",
          "That chat isn't on the desktop anymore.",
          frame.requestId
        );
      // To every phone; the open chat's change also goes out below, which is harmless
      return ctx.reply({
        type: "chat.mode",
        requestId: frame.requestId,
        chatId: frame.chatId,
        permissionMode: frame.permissionMode,
      });
    }
    case "settings.set":
      if (frame.values.permissionMode) {
        await p.setPermissionMode(frame.values.permissionMode);
        phone()?.setState({ permissionMode: frame.values.permissionMode });
      }
      return;
    default:
      return;
  }
}
