/**
 * Runs the SHIELD phone app's turns in the desktop chat. A phone message is
 * sent the way the composer sends one (same model, tools, approvals and
 * memory), in the chat the phone named or a new one, so both screens show
 * the same live turn. What changes is reported to the phone as turn frames
 * (turnTracker.ts) through the gateway in main.
 *
 * One turn at a time across desktop and phone: a phone message while
 * anything runs gets "busy".
 *
 * A code session's message waits until the session's folder is in effect
 * (folderReady), like the desktop composer, so its tools never run in the
 * folder of the session open before it.
 */
import { useCallback, useEffect, useRef } from "react";
import type {
  ErrorCode,
  PcFrame,
  PermissionMode,
  PhoneFrame,
} from "../../electron/gateway/protocol";
import { TurnTracker, type TurnSnapshot } from "./turnTracker";
import type { SavedMessage } from "./chatView";
import {
  FLUSH_MS,
  OPEN_TIMEOUT_MS,
  newId,
  phone,
  type ActiveTurn,
  type PendingSend,
  type PhoneBridgeProps,
} from "./bridge/bridgeTypes";
import { usePhoneModelState } from "./bridge/usePhoneModelState";
import { answerRequest } from "./bridge/phoneRequests";

export {
  parseModelSize,
  type PhoneBridgeProps,
  type PhoneModel,
} from "./bridge/bridgeTypes";

export function usePhoneBridge(props: PhoneBridgeProps) {
  const latest = useRef(props);
  latest.current = props;
  const active = useRef<ActiveTurn | null>(null);
  const pendingSend = useRef<PendingSend | null>(null);
  const seen = useRef<string[]>([]);
  const reply = useCallback((frame: PcFrame, connectionId?: string) => {
    phone()?.send(frame, connectionId);
  }, []);
  const setPhoneLoad = usePhoneModelState(props, reply);

  const fail = useCallback(
    (
      connectionId: string,
      code: ErrorCode,
      message: string,
      requestId?: string
    ) =>
      reply(
        { type: "error", code, message, ...(requestId ? { requestId } : {}) },
        connectionId
      ),
    [reply]
  );

  // A send whose chat never opens, or whose folder never applies, fails
  // instead of holding every later message as busy
  const waitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hold = useCallback(
    (pending: PendingSend) => {
      pendingSend.current = pending;
      if (waitTimer.current) clearTimeout(waitTimer.current);
      waitTimer.current = setTimeout(() => {
        if (pendingSend.current !== pending) return;
        pendingSend.current = null;
        fail(
          pending.connectionId,
          "internal",
          "The desktop couldn't open that session's folder. Check SHIELD on the PC.",
          pending.frame.requestId
        );
      }, OPEN_TIMEOUT_MS);
    },
    [fail]
  );
  useEffect(
    () => () => {
      if (waitTimer.current) clearTimeout(waitTimer.current);
    },
    []
  );

  const snapshot = useCallback((): TurnSnapshot | null => {
    const turn = active.current;
    if (!turn) return null;
    const p = latest.current;
    return {
      messages: p.messages.slice(turn.baseline) as unknown as SavedMessage[],
      streaming: p.streamingContent,
      runningTool: p.runningTool,
      pending: p.pendingRequest,
    };
  }, []);

  // ── Running a send once its chat is open ───────────────────────────────

  const run = useCallback(
    async (pending: PendingSend) => {
      const p = latest.current;
      const chatId = p.conversation?.id;
      if (!chatId)
        return fail(
          pending.connectionId,
          "internal",
          "No chat is open on the desktop.",
          pending.frame.requestId
        );
      const turnId = newId("t");
      const tracker = new TurnTracker(turnId, (f) => reply(f));
      active.current = {
        tracker,
        chatId,
        baseline: p.messages.length,
        stopRequested: false,
      };
      const titleBefore = p.conversation?.title;
      reply(
        {
          type: "turn.started",
          requestId: pending.frame.requestId,
          chatId,
          turnId,
          userMessageId: `${turnId}-user`,
          assistantMessageId: `${turnId}-reply`,
        },
        pending.connectionId
      );
      phone()?.setState({ activeTurn: { chatId, turnId } });
      const flush = setInterval(() => {
        const s = snapshot();
        if (s) tracker.update(s);
        tracker.flushText();
      }, FLUSH_MS);
      let outcome: "done" | "stopped" | "failed" = "done";
      let error: string | undefined;
      try {
        // The phone's pick for this chat, before the turn reads its mode
        const mode = pending.frame.permissionMode;
        if (mode && p.chatMode?.mode !== mode) {
          await p.setChatMode(chatId, mode);
          // Let the new mode render, so the send below runs with it
          await new Promise((r) => setTimeout(r, 0));
        }
        await latest.current.send(pending.frame.text);
        if (active.current?.stopRequested) outcome = "stopped";
      } catch (e) {
        outcome = "failed";
        error =
          e instanceof Error ? e.message : "The reply failed on the desktop.";
      } finally {
        clearInterval(flush);
      }
      // Let the last state from the turn render before reading it
      await new Promise((r) => setTimeout(r, 0));
      // The desktop's send shows its own errors and returns: a turn it
      // refused (a full context, no reply) ended as "done" with nothing,
      // and the phone's reply vanished without a word (2026-12-13). Its
      // error is cleared as each send starts, so one set now is this turn's.
      const refused = latest.current.loadError;
      if (outcome === "done" && refused) {
        outcome = "failed";
        error = refused;
      }
      const s = snapshot();
      const title = latest.current.conversation?.title;
      if (s)
        tracker.end(s, outcome, {
          ...(error ? { error } : {}),
          ...(title && title !== titleBefore ? { title } : {}),
        });
      active.current = null;
      phone()?.setState({ activeTurn: null });
    },
    [fail, reply, snapshot]
  );

  // A send waits here until its chat is the open one, so the composer's
  // send (and the model's history) belong to that chat
  const conversationId = props.conversation?.id;
  const messageCount = props.conversation?.messageCount ?? 0;
  const folderReady = props.folderReady;
  useEffect(() => {
    const pending = pendingSend.current;
    if (!pending || !conversationId || !folderReady) return;
    const t = pending.target;
    const ready =
      typeof t === "string"
        ? conversationId === t
        : conversationId !== t.newAfter && messageCount === 0;
    if (!ready) return;
    pendingSend.current = null;
    if (typeof t !== "string") latest.current.markPhoneChat();
    void run(pending);
  }, [conversationId, messageCount, folderReady, run]);

  // ── Requests from the phone ─────────────────────────────────────────────

  const onRequest = useCallback(
    (frame: PhoneFrame, connectionId: string) =>
      answerRequest(frame, connectionId, {
        props: latest.current,
        active,
        pendingSend,
        seen,
        reply,
        fail,
        hold,
        run,
        setPhoneLoad,
      }),
    [fail, hold, reply, run, setPhoneLoad]
  );

  useEffect(() => {
    const api = phone();
    if (!api) return;
    const off = api.onRequest(
      (frame, connectionId) => void onRequest(frame, connectionId)
    );
    api.ready(true);
    return () => {
      off();
      api.ready(false);
    };
  }, [onRequest]);

  useEffect(() => {
    phone()?.setState({ permissionMode: props.permissionMode });
  }, [props.permissionMode]);
  // The open chat's mode changed on the desktop: tell the phones
  const openChatId = props.chatMode?.chatId;
  const openChatMode = props.chatMode?.mode;
  const lastChatMode = useRef<{ chatId: string; mode: PermissionMode } | null>(
    null
  );
  useEffect(() => {
    const before = lastChatMode.current;
    lastChatMode.current =
      openChatId && openChatMode
        ? { chatId: openChatId, mode: openChatMode }
        : null;
    if (
      !openChatId ||
      !openChatMode ||
      before?.chatId !== openChatId ||
      before.mode === openChatMode
    )
      return;
    reply({
      type: "chat.mode",
      chatId: openChatId,
      permissionMode: openChatMode,
    });
  }, [openChatId, openChatMode, reply]);

  /** The desktop's own Allow and Deny, so the phone hears who answered */
  const approveFromDesktop = useCallback(
    () => active.current?.tracker.noteDecision("allow_once", "desktop"),
    []
  );
  const denyFromDesktop = useCallback(
    () => active.current?.tracker.noteDecision("deny", "desktop"),
    []
  );

  return { approveFromDesktop, denyFromDesktop };
}
