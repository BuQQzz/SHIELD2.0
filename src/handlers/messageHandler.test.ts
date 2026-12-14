import { afterEach, describe, expect, it, vi } from "vitest";
import { createMessageHandler } from "./messageHandler";
import { useGenerationStore } from "../store/generationStore";
import { useSettingsStore } from "../store/settingsStore";
import { DEFAULT_SETTINGS } from "../types/settings";
import type { Message } from "../hooks/useLlama";
import type { SavedCapsule } from "../types/electron";
import { UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE } from "./toolCallParsing";

const originalSettings = useSettingsStore.getState().settings;

afterEach(() => {
  useSettingsStore.setState({ settings: originalSettings });
  useGenerationStore.setState({ lastSummary: null, lastCapsule: null });
  vi.restoreAllMocks();
});

describe("messageHandler capsule persistence", () => {
  it("keeps a first-attempt capsule on the saved reply after an MCP retry", async () => {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        mcp: {
          ...DEFAULT_SETTINGS.mcp,
          enabled: true,
          allowedTools: ["write_file"],
        },
      },
    });

    const capsule: SavedCapsule = {
      requests: ["earlier request"],
      earlierRequests: 0,
      steps: [],
      earlierSteps: 0,
      note: "State: ready.",
      modelHistory: [],
      replacedEntries: 1,
    };
    const sendStreamingMessage = vi
      .fn()
      .mockImplementationOnce(async () => {
        useGenerationStore
          .getState()
          .record(null, null, "First summary", capsule);
        return "I don't have direct access to your computer.";
      })
      .mockImplementationOnce(async () => {
        useGenerationStore.getState().record(null, null, null, null);
        return "I can do that.";
      });
    const saved: Message[] = [];
    const handler = createMessageHandler({
      isModelLoaded: true,
      currentConversation: {
        id: "existing",
        kind: "code",
        messages: [
          {
            id: "old",
            role: "user",
            content: "earlier request",
            timestamp: new Date(),
          },
        ],
      },
      setMessages: vi.fn(),
      setIsGenerating: vi.fn(),
      setStreamingContent: vi.fn(),
      streamingContentRef: { current: "" },
      sendStreamingMessage,
      addMessage: (message) => saved.push(message),
      generateTitle: vi.fn().mockResolvedValue(null),
      updateTitle: vi.fn(),
      saveCurrentConversation: vi.fn().mockResolvedValue(undefined),
      modelSettings: DEFAULT_SETTINGS.model,
      isMCPReady: true,
    });

    await handler("create an html file");

    expect(sendStreamingMessage).toHaveBeenCalledTimes(2);
    expect(saved.at(-1)).toMatchObject({
      role: "assistant",
      content: "I can do that.",
      summary: "First summary",
      capsule,
    });
  });
});

describe("Gemma 4 native tool-call safety", () => {
  type SendStreamingMessage = Parameters<
    typeof createMessageHandler
  >[0]["sendStreamingMessage"];
  const nativeCall =
    '<|tool_call>call:write_file{path:<|"|>C:/a.txt<|"|>,content:<|"|>changed<|"|>}<tool_call|>';
  const xmlCall =
    '<tool_call><server>filesystem</server><tool>write_file</tool><arguments>{"path":"C:/a.txt","content":"changed"}</arguments></tool_call>';

  function makeHandler(sendStreamingMessage: SendStreamingMessage) {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        mcp: {
          ...DEFAULT_SETTINGS.mcp,
          enabled: true,
          allowedTools: ["write_file"],
        },
      },
    });
    const saved: Message[] = [];
    const handleToolCallRequest = vi
      .fn()
      .mockResolvedValue({ success: true, data: { content: "wrote file" } });
    const handler = createMessageHandler({
      isModelLoaded: true,
      currentConversation: { id: "existing", kind: "code", messages: [] },
      setMessages: vi.fn(),
      setIsGenerating: vi.fn(),
      setStreamingContent: vi.fn(),
      streamingContentRef: { current: "" },
      sendStreamingMessage,
      addMessage: (message) => saved.push(message),
      generateTitle: vi.fn().mockResolvedValue(null),
      updateTitle: vi.fn(),
      saveCurrentConversation: vi.fn().mockResolvedValue(undefined),
      modelSettings: DEFAULT_SETTINGS.model,
      isMCPReady: true,
      handleToolCallRequest,
    });
    return { handler, saved, handleToolCallRequest };
  }

  it("replaces a native call with an unrun error and skips MCP retry", async () => {
    const sendStreamingMessage = vi
      .fn<SendStreamingMessage>()
      .mockResolvedValue("<|tool_call>call:");
    const { handler, saved, handleToolCallRequest } =
      makeHandler(sendStreamingMessage);

    await handler("write a file");

    expect(sendStreamingMessage).toHaveBeenCalledTimes(1);
    expect(handleToolCallRequest).not.toHaveBeenCalled();
    expect(saved.at(-1)).toMatchObject({
      role: "assistant",
      content: UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE,
    });
  });

  it("stops tool chaining when a continuation emits a native call", async () => {
    const sendStreamingMessage = vi
      .fn<SendStreamingMessage>()
      .mockResolvedValueOnce(xmlCall)
      .mockResolvedValueOnce(`${nativeCall}\n${xmlCall}`);
    const { handler, saved, handleToolCallRequest } =
      makeHandler(sendStreamingMessage);

    await handler("write a file");

    expect(handleToolCallRequest).toHaveBeenCalledTimes(1);
    expect(sendStreamingMessage).toHaveBeenCalledTimes(2);
    expect(saved.at(-1)).toMatchObject({
      role: "assistant",
      content: UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE,
    });
  });
});

describe("a turn's running mark", () => {
  it("is set and saved while the turn works, and cleared when it ends", async () => {
    const { useConversationStore } =
      await import("@/stores/conversation-store");
    const { APP_RUN } = await import("@/lib/interruptedTurn");
    useConversationStore.setState({
      currentConversation: {
        id: "c1",
        title: "t",
        messages: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const marks: (string | undefined)[] = [];
    const saveCurrentConversation = vi.fn(async () => {
      marks.push(
        useConversationStore.getState().currentConversation?.turnRunning
      );
    });
    let duringTurn: string | undefined;
    const handler = createMessageHandler({
      isModelLoaded: true,
      currentConversation: { id: "c1", messages: [] },
      setMessages: vi.fn(),
      setIsGenerating: vi.fn(),
      setStreamingContent: vi.fn(),
      streamingContentRef: { current: "" },
      sendStreamingMessage: vi.fn(async () => {
        duringTurn =
          useConversationStore.getState().currentConversation?.turnRunning;
        return "Hello.";
      }),
      addMessage: vi.fn(),
      generateTitle: vi.fn().mockResolvedValue(null),
      updateTitle: vi.fn(),
      saveCurrentConversation,
      modelSettings: DEFAULT_SETTINGS.model,
    });

    await handler("hi");

    expect(duringTurn).toBe(APP_RUN);
    expect(marks[0]).toBe(APP_RUN);
    expect(marks.at(-1)).toBeUndefined();
    expect(
      useConversationStore.getState().currentConversation?.turnRunning
    ).toBeUndefined();
  });
});
