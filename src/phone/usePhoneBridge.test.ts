import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { PcFrame, PhoneFrame } from "../../electron/gateway/protocol";
import { usePhoneBridge, type PhoneBridgeProps } from "./usePhoneBridge";

type Listener = (frame: PhoneFrame, connectionId: string) => void;

let listener: Listener | null;
let sent: PcFrame[];

beforeEach(() => {
  listener = null;
  sent = [];
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    phone: {
      onRequest: (cb: Listener) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      ready: () => {},
      send: (frame: PcFrame) => sent.push(frame),
      setState: () => {},
    },
  };
});
afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

function props(over: Partial<PhoneBridgeProps> = {}): PhoneBridgeProps {
  return {
    messages: [],
    streamingContent: "",
    isGenerating: false,
    runningTool: null,
    pendingRequest: null,
    conversation: { id: "chat-old", title: "Old", messageCount: 2 },
    folderReady: true,
    isModelLoaded: true,
    isModelLoading: false,
    model: { id: "m", name: "Model" },
    models: [],
    loadError: null,
    lowMemory: false,
    loadModel: () => {},
    permissionMode: "ask",
    chatMode: null,
    setChatMode: async () => true,
    send: vi.fn(async () => {}),
    stop: async () => {},
    approve: () => {},
    deny: () => {},
    openChat: vi.fn(async () => {}),
    newChat: vi.fn(),
    newSession: vi.fn(async () => null),
    markPhoneChat: () => {},
    setPermissionMode: async () => {},
    ...over,
  };
}

const codeSend = (over: Partial<Extract<PhoneFrame, { type: "chat.send" }>>) =>
  ({
    type: "chat.send",
    requestId: "r1",
    text: "Why does the build fail?",
    clientMessageId: "m1",
    kind: "code",
    folder: "C:\\site",
    ...over,
  }) as const;

describe("usePhoneBridge code sessions", () => {
  it("starts a new session in the phone's folder and sends once the folder is in effect", async () => {
    const p = props();
    const { rerender } = renderHook(
      (q: PhoneBridgeProps) => usePhoneBridge(q),
      {
        initialProps: p,
      }
    );
    await act(async () => listener?.(codeSend({}), "conn1"));
    expect(p.newSession).toHaveBeenCalledWith("C:\\site", undefined);
    expect(p.newChat).not.toHaveBeenCalled();

    // The new session is open, its folder still applying: nothing is sent
    const opened = {
      ...p,
      conversation: { id: "conv-new", title: "New session", messageCount: 0 },
      folderReady: false,
    };
    await act(async () => rerender(opened));
    expect(p.send).not.toHaveBeenCalled();

    await act(async () => rerender({ ...opened, folderReady: true }));
    expect(p.send).toHaveBeenCalledWith("Why does the build fail?");
    expect(sent[0]).toMatchObject({
      type: "turn.started",
      requestId: "r1",
      chatId: "conv-new",
    });
    await vi.waitFor(() =>
      expect(sent.some((f) => f.type === "turn.ended")).toBe(true)
    );
  });

  it("tells the phone why a session couldn't start", async () => {
    const p = props({
      newSession: vi.fn(async () => "That project isn't on the PC anymore."),
    });
    renderHook(() => usePhoneBridge(p));
    await act(async () =>
      listener?.(codeSend({ folder: undefined, projectId: "gone" }), "conn1")
    );
    expect(sent).toEqual([
      {
        type: "error",
        requestId: "r1",
        code: "not_found",
        message: "That project isn't on the PC anymore.",
      },
    ]);
  });

  it("waits for the folder of an open session before sending to it", async () => {
    const p = props({
      conversation: { id: "conv-9", title: "Fix", messageCount: 4 },
      folderReady: false,
    });
    const { rerender } = renderHook(
      (q: PhoneBridgeProps) => usePhoneBridge(q),
      {
        initialProps: p,
      }
    );
    await act(async () =>
      listener?.(
        codeSend({ chatId: "conv-9", kind: undefined, folder: undefined }),
        "conn1"
      )
    );
    expect(p.openChat).not.toHaveBeenCalled();
    expect(p.send).not.toHaveBeenCalled();
    await act(async () => rerender({ ...p, folderReady: true }));
    expect(p.send).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(sent.some((f) => f.type === "turn.ended")).toBe(true)
    );
  });

  it("fails a send whose folder never applies, so later ones aren't busy", async () => {
    vi.useFakeTimers();
    try {
      const p = props({
        conversation: { id: "conv-9", title: "Fix", messageCount: 4 },
        folderReady: false,
      });
      renderHook(() => usePhoneBridge(p));
      await act(async () =>
        listener?.(
          codeSend({ chatId: "conv-9", kind: undefined, folder: undefined }),
          "conn1"
        )
      );
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(sent.at(-1)).toMatchObject({
        type: "error",
        requestId: "r1",
        code: "internal",
      });
      expect(p.send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("usePhoneBridge turns the desktop refuses", () => {
  it("ends a turn the desktop refused as failed, with its reason", async () => {
    const reason =
      "The tools of your connected services leave too little room.";
    const p = props({
      conversation: { id: "chat-1", title: "Chat", messageCount: 2 },
    });
    // The desktop's send shows its error and returns, as handleSendMessage does
    p.send = vi.fn(async () => {
      p.loadError = reason;
    });
    renderHook(() => usePhoneBridge(p));
    await act(async () =>
      listener?.(
        {
          type: "chat.send",
          requestId: "r1",
          chatId: "chat-1",
          text: "List the files",
          clientMessageId: "m1",
        },
        "conn1"
      )
    );
    await vi.waitFor(() =>
      expect(sent.some((f) => f.type === "turn.ended")).toBe(true)
    );
    expect(sent.find((f) => f.type === "turn.ended")).toMatchObject({
      outcome: "failed",
      error: reason,
    });
  });
});
