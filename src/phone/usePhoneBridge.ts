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
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ErrorCode,
  ModelState,
  PcFrame,
  PermissionMode,
  PhoneFrame,
} from "../../electron/gateway/protocol";
import type { Message } from "../hooks/useLlama";
import {
  TurnTracker,
  type PendingApproval,
  type TurnSnapshot,
} from "./turnTracker";
import type { SavedMessage } from "./chatView";

const FLUSH_MS = 50;
/** How long a send waits for its chat to open and its folder to apply */
const OPEN_TIMEOUT_MS = 30_000;
/** Remembered clientMessageIds, so a resend after a reconnect runs once */
const SEEN_MAX = 200;

export interface PhoneBridgeProps {
  messages: Message[];
  streamingContent: string;
  isGenerating: boolean;
  runningTool: { tool: string; target?: string } | null;
  pendingRequest: PendingApproval | null;
  conversation: { id: string; title: string; messageCount: number } | null;
  /** The open conversation can take a message: a code session's folder is in effect */
  folderReady: boolean;
  isModelLoaded: boolean;
  isModelLoading: boolean;
  model: { id: string; name: string; remote?: boolean } | null;
  /** Models the phone can switch to: installed here, plus the loaded one */
  models: PhoneModel[];
  /** Why the last load failed, if it did */
  loadError: string | null;
  /** The desktop is asking whether to load despite low free memory */
  lowMemory: boolean;
  /** Loads a model the phone picked; the phone user already confirmed */
  loadModel: (id: string) => void;
  /** The default a new chat starts with (Settings) */
  permissionMode: PermissionMode;
  /** The open chat's own mode */
  chatMode: { chatId: string; mode: PermissionMode } | null;
  /** Sets a chat's mode and saves it; false when the chat is gone */
  setChatMode: (chatId: string, mode: PermissionMode) => Promise<boolean>;
  /** The composer's send: resolves when the turn is over */
  send: (text: string) => Promise<void>;
  stop: () => Promise<void>;
  approve: () => void;
  deny: () => void;
  openChat: (id: string) => Promise<void>;
  newChat: (projectId?: string) => void;
  /**
   * Opens a new code session in folder, or in the project's folder. Null once
   * it is opening; otherwise why it can't, in plain words.
   */
  newSession: (folder?: string, projectId?: string) => Promise<string | null>;
  markPhoneChat: () => void;
  setPermissionMode: (mode: PermissionMode) => Promise<void>;
}

/** "12.3 GB" as the library writes sizes, in bytes; undefined if unreadable */
export function parseModelSize(size: string | undefined): number | undefined {
  const m = size?.match(/^([\d.]+)\s*GB$/i);
  return m ? Math.round(Number(m[1]) * 1e9) : undefined;
}

export interface PhoneModel {
  id: string;
  name: string;
  sizeBytes?: number;
  remote?: boolean;
}

interface PendingSend {
  frame: Extract<PhoneFrame, { type: "chat.send" }>;
  connectionId: string;
  /** The chat to send in; "new" waits for a new one to open */
  target: string | { newAfter: string | undefined };
}

interface ActiveTurn {
  tracker: TurnTracker;
  chatId: string;
  /** Messages in the chat before this turn */
  baseline: number;
  stopRequested: boolean;
}

const phone = () => window.electronAPI?.phone;

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function usePhoneBridge(props: PhoneBridgeProps) {
  const latest = useRef(props);
  latest.current = props;
  const active = useRef<ActiveTurn | null>(null);
  const pendingSend = useRef<PendingSend | null>(null);
  const seen = useRef<string[]>([]);
  /** A load the phone asked for, until it ends */
  const [phoneLoad, setPhoneLoad] = useState<{
    modelId: string;
    requestId: string;
    started: boolean;
  } | null>(null);

  const reply = useCallback((frame: PcFrame, connectionId?: string) => {
    phone()?.send(frame, connectionId);
  }, []);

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
    async (frame: PhoneFrame, connectionId: string) => {
      const p = latest.current;
      switch (frame.type) {
        case "chat.send": {
          if (seen.current.includes(frame.clientMessageId)) return; // a resend after a reconnect
          if (
            active.current ||
            pendingSend.current ||
            p.isGenerating ||
            p.pendingRequest
          ) {
            return fail(
              connectionId,
              "busy",
              "SHIELD is working on another reply. Try again when it finishes.",
              frame.requestId
            );
          }
          if (!p.isModelLoaded) {
            return fail(
              connectionId,
              "no_model",
              "No model is loaded on the desktop. Load one first.",
              frame.requestId
            );
          }
          seen.current = [
            ...seen.current.slice(-(SEEN_MAX - 1)),
            frame.clientMessageId,
          ];
          const current = p.conversation?.id;
          if (frame.chatId) {
            hold({ frame, connectionId, target: frame.chatId });
            if (current !== frame.chatId) {
              try {
                await p.openChat(frame.chatId);
              } catch {
                pendingSend.current = null;
                return fail(
                  connectionId,
                  "not_found",
                  "That chat isn't on the desktop anymore.",
                  frame.requestId
                );
              }
            } else if (p.folderReady) {
              // Already open: the effect won't fire, so start here
              pendingSend.current = null;
              void run({ frame, connectionId, target: frame.chatId });
            }
            // Open with its folder still applying: the effect starts it once ready
          } else {
            hold({ frame, connectionId, target: { newAfter: current } });
            if (frame.kind === "code") {
              const why = await p
                .newSession(frame.folder, frame.projectId)
                .catch(() => "The session didn't start on the desktop.");
              if (why) {
                pendingSend.current = null;
                return fail(connectionId, "not_found", why, frame.requestId);
              }
            } else {
              p.newChat(frame.projectId);
            }
          }
          return;
        }
        case "turn.stop": {
          const turn = active.current;
          if (!turn || turn.tracker.turnId !== frame.turnId) return;
          turn.stopRequested = true;
          await p.stop();
          return;
        }
        case "approval.answer": {
          const turn = active.current;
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
          return reply(
            { type: "models", requestId: frame.requestId, items },
            connectionId
          );
        }
        case "model.load": {
          if (!p.models.some((m) => m.id === frame.modelId)) {
            return fail(
              connectionId,
              "not_found",
              "That model isn't on the PC anymore.",
              frame.requestId
            );
          }
          if (p.isGenerating || p.isModelLoading || active.current) {
            return fail(
              connectionId,
              "busy",
              "The PC is busy. Try again when the reply is done.",
              frame.requestId
            );
          }
          if (p.isModelLoaded && p.model?.id === frame.modelId) {
            return reply(
              {
                type: "model.status",
                requestId: frame.requestId,
                state: "loaded",
                model: { id: p.model.id, name: p.model.name },
              },
              connectionId
            );
          }
          setPhoneLoad({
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
            return fail(
              connectionId,
              "not_found",
              "That chat isn't on the desktop anymore.",
              frame.requestId
            );
          // To every phone; the open chat's change also goes out below, which is harmless
          return reply({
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
    },
    [fail, hold, reply, run]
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

  // ── What a welcome frame needs ──────────────────────────────────────────

  const loadingName = phoneLoad
    ? props.models.find((m) => m.id === phoneLoad.modelId)?.name
    : undefined;
  const modelState: ModelState = props.isModelLoading
    ? {
        state: "loading",
        ...(phoneLoad && loadingName
          ? { model: { id: phoneLoad.modelId, name: loadingName } }
          : {}),
      }
    : props.isModelLoaded && props.model
      ? {
          state: "loaded",
          model: {
            id: props.model.id,
            name: props.model.name,
            ...(props.model.remote ? { remote: true } : {}),
          },
        }
      : { state: "none" };

  // A load the phone started: once it is under way and then over, tell the
  // phones how it went when it didn't end with that model loaded
  const { isModelLoading, isModelLoaded, loadError, lowMemory } = props;
  const loadedId = props.model?.id;
  useEffect(() => {
    if (!phoneLoad) return;
    if (isModelLoading) {
      if (!phoneLoad.started) setPhoneLoad({ ...phoneLoad, started: true });
      return;
    }
    if (lowMemory) {
      reply({
        type: "model.status",
        requestId: phoneLoad.requestId,
        state: "failed",
        error:
          "The PC is low on free memory for that model. Confirm on the desktop to load it anyway.",
      });
      setPhoneLoad(null);
      return;
    }
    if (!phoneLoad.started) return;
    if (!(isModelLoaded && loadedId === phoneLoad.modelId)) {
      reply({
        type: "model.status",
        requestId: phoneLoad.requestId,
        state: "failed",
        error:
          loadError ?? "The model didn't load. Check SHIELD on the desktop.",
      });
    }
    setPhoneLoad(null);
  }, [
    phoneLoad,
    isModelLoading,
    isModelLoaded,
    loadedId,
    loadError,
    lowMemory,
    reply,
  ]);

  // A load that never starts (the desktop refused it before loading)
  useEffect(() => {
    if (!phoneLoad || phoneLoad.started) return;
    const timer = setTimeout(() => {
      reply({
        type: "model.status",
        requestId: phoneLoad.requestId,
        state: "failed",
        error: "The PC didn't start loading that model.",
      });
      setPhoneLoad(null);
    }, 10_000);
    return () => clearTimeout(timer);
  }, [phoneLoad, reply]);
  const modelKey = JSON.stringify(modelState);
  useEffect(() => {
    phone()?.setState({ model: JSON.parse(modelKey) as ModelState });
  }, [modelKey]);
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
