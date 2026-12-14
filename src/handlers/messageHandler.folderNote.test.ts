import { afterEach, describe, expect, it, vi } from "vitest";
import { createMessageHandler, refersToFiles } from "./messageHandler";
import { useGenerationStore } from "../store/generationStore";
import { useSettingsStore } from "../store/settingsStore";
import { DEFAULT_SETTINGS } from "../types/settings";

const originalSettings = useSettingsStore.getState().settings;

afterEach(() => {
  useSettingsStore.setState({ settings: originalSettings });
  useGenerationStore.setState({ lastSummary: null, lastCapsule: null });
  vi.restoreAllMocks();
});

describe("the [Current folder] note", () => {
  it("recognises requests about files", () => {
    for (const request of [
      "What's in this folder?",
      "list the files",
      "Read notes.txt and tell me the meeting time.",
      "How is this project laid out?",
      "fix the failing test in src/app.test.ts",
      "summarise the README",
      "open C:/Users/me/plan.md",
      "look in ./docs",
      "is there a package.json in here?",
    ]) {
      expect(refersToFiles(request), request).toBe(true);
    }
  });

  it("leaves questions answered from knowledge alone", () => {
    for (const request of [
      "explain MCP",
      "What is 17 multiplied by 23?",
      "What's the newest Node.js release?",
      "Write a haiku about autumn.",
      "How do React hooks work?",
    ]) {
      expect(refersToFiles(request), request).toBe(false);
    }
  });

  it("is sent with a file request and not with a knowledge question", async () => {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        mcp: {
          ...DEFAULT_SETTINGS.mcp,
          enabled: true,
          workspaceFolder: "C:/work",
        },
      },
    });
    const sendStreamingMessage = vi.fn().mockResolvedValue("Done.");
    const handler = createMessageHandler({
      isModelLoaded: true,
      currentConversation: { id: "session", kind: "code", messages: [] },
      setMessages: vi.fn(),
      setIsGenerating: vi.fn(),
      setStreamingContent: vi.fn(),
      streamingContentRef: { current: "" },
      sendStreamingMessage,
      addMessage: vi.fn(),
      generateTitle: vi.fn().mockResolvedValue(null),
      updateTitle: vi.fn(),
      saveCurrentConversation: vi.fn().mockResolvedValue(undefined),
      modelSettings: DEFAULT_SETTINGS.model,
      isMCPReady: true,
    });

    await handler("What's in this folder?");
    await handler("explain MCP");

    const sent = sendStreamingMessage.mock.calls.map(([message]) => message);
    expect(sent[0]).toBe("What's in this folder?\n\n[Current folder: C:/work]");
    expect(sent[1]).toBe("explain MCP");
  });

  it("saves the chat when the reply fails", async () => {
    const saveCurrentConversation = vi.fn().mockResolvedValue(undefined);
    const addMessage = vi.fn();
    const handler = createMessageHandler({
      isModelLoaded: true,
      currentConversation: { id: "session", kind: "code", messages: [] },
      setMessages: vi.fn(),
      setIsGenerating: vi.fn(),
      setStreamingContent: vi.fn(),
      streamingContentRef: { current: "" },
      sendStreamingMessage: vi
        .fn()
        .mockRejectedValue(
          new Error("The model used its whole reply limit thinking")
        ),
      addMessage,
      generateTitle: vi.fn().mockResolvedValue(null),
      updateTitle: vi.fn(),
      saveCurrentConversation,
      modelSettings: DEFAULT_SETTINGS.model,
      isMCPReady: true,
    });

    await handler("Add a section to the checklist");

    expect(addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: "user" })
    );
    expect(saveCurrentConversation).toHaveBeenCalledOnce();
  });

  it("asks once more for the call when a reply only says what it will do", async () => {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        mcp: {
          ...DEFAULT_SETTINGS.mcp,
          enabled: true,
          workspaceFolder: "C:/work",
        },
      },
    });
    const sendStreamingMessage = vi
      .fn()
      .mockResolvedValueOnce("I'll add the section to the end of notes.md.")
      .mockResolvedValueOnce("Done.");
    const handler = createMessageHandler({
      isModelLoaded: true,
      currentConversation: { id: "session", kind: "code", messages: [] },
      setMessages: vi.fn(),
      setIsGenerating: vi.fn(),
      setStreamingContent: vi.fn(),
      streamingContentRef: { current: "" },
      sendStreamingMessage,
      addMessage: vi.fn(),
      generateTitle: vi.fn().mockResolvedValue(null),
      updateTitle: vi.fn(),
      saveCurrentConversation: vi.fn().mockResolvedValue(undefined),
      modelSettings: DEFAULT_SETTINGS.model,
      isMCPReady: true,
    });

    await handler("Add a section to the end of notes.md");

    expect(sendStreamingMessage).toHaveBeenCalledTimes(2);
    expect(sendStreamingMessage.mock.calls[1]?.[0]).toMatch(
      /^You said what you would do but made no tool call/
    );
  });

  it("is never sent in a chat, which has no file tools", async () => {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        mcp: {
          ...DEFAULT_SETTINGS.mcp,
          enabled: true,
          workspaceFolder: "C:/work",
        },
      },
    });
    const sendStreamingMessage = vi.fn().mockResolvedValue("Done.");
    const handler = createMessageHandler({
      isModelLoaded: true,
      currentConversation: { id: "chat", messages: [] },
      setMessages: vi.fn(),
      setIsGenerating: vi.fn(),
      setStreamingContent: vi.fn(),
      streamingContentRef: { current: "" },
      sendStreamingMessage,
      addMessage: vi.fn(),
      generateTitle: vi.fn().mockResolvedValue(null),
      updateTitle: vi.fn(),
      saveCurrentConversation: vi.fn().mockResolvedValue(undefined),
      modelSettings: DEFAULT_SETTINGS.model,
      isMCPReady: true,
    });

    await handler("What's in this folder?");

    expect(sendStreamingMessage.mock.calls[0]?.[0]).toBe(
      "What's in this folder?"
    );
  });
});
