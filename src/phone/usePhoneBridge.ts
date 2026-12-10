/**
 * Runs the SHIELD phone app's turns in the desktop chat. A phone message is
 * sent the way the composer sends one (same model, tools, approvals and
 * memory), in the chat the phone named or a new one, so both screens show
 * the same live turn. What changes is reported to the phone as turn frames
 * (turnTracker.ts) through the gateway in main.
 *
 * One turn at a time across desktop and phone: a phone message while
 * anything runs gets "busy".
 */
import { useCallback, useEffect, useRef } from "react";
import type {
  ErrorCode,
  ModelState,
  PcFrame,
  PermissionMode,
  PhoneFrame,
} from "../../electron/gateway/protocol";
import type { Message } from "../hooks/useLlama";
import { TurnTracker, type PendingApproval, type TurnSnapshot } from "./turnTracker";
import type { SavedMessage } from "./chatView";

const FLUSH_MS = 50;
/** Remembered clientMessageIds, so a resend after a reconnect runs once */
const SEEN_MAX = 200;

export interface PhoneBridgeProps {
  messages: Message[];
  streamingContent: string;
  isGenerating: boolean;
  runningTool: { tool: string; target?: string } | null;
  pendingRequest: PendingApproval | null;
  conversation: { id: string; title: string; messageCount: number } | null;
  isModelLoaded: boolean;
  isModelLoading: boolean;
  model: { id: string; name: string; remote?: boolean } | null;
  permissionMode: PermissionMode;
  /** The composer's send: resolves when the turn is over */
  send: (text: string) => Promise<void>;
  stop: () => Promise<void>;
  approve: () => void;
  deny: () => void;
  openChat: (id: string) => Promise<void>;
  newChat: () => void;
  markPhoneChat: () => void;
  setPermissionMode: (mode: PermissionMode) => Promise<void>;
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

  const reply = useCallback((frame: PcFrame, connectionId?: string) => {
    phone()?.send(frame, connectionId);
  }, []);

  const fail = useCallback(
    (connectionId: string, code: ErrorCode, message: string, requestId?: string) =>
      reply({ type: "error", code, message, ...(requestId ? { requestId } : {}) }, connectionId),
    [reply]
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
      if (!chatId) return fail(pending.connectionId, "internal", "No chat is open on the desktop.", pending.frame.requestId);
      const turnId = newId("t");
      const tracker = new TurnTracker(turnId, (f) => reply(f));
      active.current = { tracker, chatId, baseline: p.messages.length, stopRequested: false };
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
        await p.send(pending.frame.text);
        if (active.current?.stopRequested) outcome = "stopped";
      } catch (e) {
        outcome = "failed";
        error = e instanceof Error ? e.message : "The reply failed on the desktop.";
      } finally {
        clearInterval(flush);
      }
      // Let the last state from the turn render before reading it
      await new Promise((r) => setTimeout(r, 0));
      const s = snapshot();
      const title = latest.current.conversation?.title;
      if (s) tracker.end(s, outcome, { ...(error ? { error } : {}), ...(title && title !== titleBefore ? { title } : {}) });
      active.current = null;
      phone()?.setState({ activeTurn: null });
    },
    [fail, reply, snapshot]
  );

  // A send waits here until its chat is the open one, so the composer's
  // send (and the model's history) belong to that chat
  const conversationId = props.conversation?.id;
  const messageCount = props.conversation?.messageCount ?? 0;
  useEffect(() => {
    const pending = pendingSend.current;
    if (!pending || !conversationId) return;
    const t = pending.target;
    const ready = typeof t === "string" ? conversationId === t : conversationId !== t.newAfter && messageCount === 0;
    if (!ready) return;
    pendingSend.current = null;
    if (typeof t !== "string") latest.current.markPhoneChat();
    void run(pending);
  }, [conversationId, messageCount, run]);

  // ── Requests from the phone ─────────────────────────────────────────────

  const onRequest = useCallback(
    async (frame: PhoneFrame, connectionId: string) => {
      const p = latest.current;
      switch (frame.type) {
        case "chat.send": {
          if (seen.current.includes(frame.clientMessageId)) return; // a resend after a reconnect
          if (active.current || pendingSend.current || p.isGenerating || p.pendingRequest) {
            return fail(connectionId, "busy", "SHIELD is working on another reply. Try again when it finishes.", frame.requestId);
          }
          if (!p.isModelLoaded) {
            return fail(connectionId, "no_model", "No model is loaded on the desktop. Load one first.", frame.requestId);
          }
          seen.current = [...seen.current.slice(-(SEEN_MAX - 1)), frame.clientMessageId];
          const current = p.conversation?.id;
          if (frame.chatId) {
            pendingSend.current = { frame, connectionId, target: frame.chatId };
            if (current !== frame.chatId) {
              try {
                await p.openChat(frame.chatId);
              } catch {
                pendingSend.current = null;
                return fail(connectionId, "not_found", "That chat isn't on the desktop anymore.", frame.requestId);
              }
            } else {
              // Already open: the effect won't fire, so start here
              pendingSend.current = null;
              void run({ frame, connectionId, target: frame.chatId });
            }
          } else {
            pendingSend.current = { frame, connectionId, target: { newAfter: current } };
            p.newChat();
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
          if (!turn || turn.tracker.approvalId !== frame.approvalId || !p.pendingRequest) return;
          turn.tracker.noteDecision(frame.decision, "phone");
          if (frame.decision === "allow_once") p.approve();
          else p.deny();
          return;
        }
        case "model.list": {
          const items = p.model ? [{ id: p.model.id, name: p.model.name, ...(p.model.remote ? { remote: true } : {}) }] : [];
          return reply({ type: "models", requestId: frame.requestId, items }, connectionId);
        }
        case "model.load":
          return fail(
            connectionId,
            "bad_request",
            "Switching models from the phone isn't available yet. Switch it on the desktop.",
            frame.requestId
          );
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
    [fail, reply, run]
  );

  useEffect(() => {
    const api = phone();
    if (!api) return;
    const off = api.onRequest((frame, connectionId) => void onRequest(frame, connectionId));
    api.ready(true);
    return () => {
      off();
      api.ready(false);
    };
  }, [onRequest]);

  // ── What a welcome frame needs ──────────────────────────────────────────

  const modelState: ModelState = props.isModelLoaded && props.model
    ? { state: "loaded", model: { id: props.model.id, name: props.model.name, ...(props.model.remote ? { remote: true } : {}) } }
    : props.isModelLoading
      ? { state: "loading" }
      : { state: "none" };
  const modelKey = JSON.stringify(modelState);
  useEffect(() => {
    phone()?.setState({ model: JSON.parse(modelKey) as ModelState });
  }, [modelKey]);
  useEffect(() => {
    phone()?.setState({ permissionMode: props.permissionMode });
  }, [props.permissionMode]);

  /** The desktop's own Allow and Deny, so the phone hears who answered */
  const approveFromDesktop = useCallback(() => active.current?.tracker.noteDecision("allow_once", "desktop"), []);
  const denyFromDesktop = useCallback(() => active.current?.tracker.noteDecision("deny", "desktop"), []);

  return { approveFromDesktop, denyFromDesktop };
}
