import { afterEach, describe, expect, it, vi } from "vitest";
import { createMessageHandler } from "./messageHandler";
import { useGenerationStore } from "../store/generationStore";
import { useSettingsStore } from "../store/settingsStore";
import { DEFAULT_SETTINGS } from "../types/settings";
import type { Message } from "../hooks/useLlama";

const originalSettings = useSettingsStore.getState().settings;

afterEach(() => {
  useSettingsStore.setState({ settings: originalSettings });
  useGenerationStore.setState({ lastSummary: null, lastCapsule: null });
  vi.restoreAllMocks();
});

describe("messageHandler OpenAI-style tool call roundtrip", () => {
  type HandlerProps = Parameters<typeof createMessageHandler>[0];
  type SendStreamingMessage = HandlerProps["sendStreamingMessage"];
  type ToolHandler = NonNullable<HandlerProps["handleToolCallRequest"]>;

  const callId = "native-message-handler-write";
  const args = { path: "C:/workspace/note.txt", content: "Hello\nworld" };
  const envelope = `\`\`\`json\n${JSON.stringify({
    tool_calls: [
      {
        id: callId,
        type: "function",
        function: {
          name: "filesystem.write_file",
          arguments: JSON.stringify(args),
        },
      },
    ],
  })}\n\`\`\``;

  function makeHandler(
    sendStreamingMessage: SendStreamingMessage,
    handleToolCallRequest: ToolHandler
  ) {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        mcp: {
          ...DEFAULT_SETTINGS.mcp,
          enabled: true,
          allowedTools: ["write_file"],
          workspaceFolder: "C:/workspace",
        },
      },
    });
    const saved: Message[] = [];
    const saveCurrentConversation = vi.fn().mockResolvedValue(undefined);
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
      saveCurrentConversation,
      modelSettings: DEFAULT_SETTINGS.model,
      isMCPReady: true,
      handleToolCallRequest,
    });
    return { handler, saved, saveCurrentConversation };
  }

  it("waits for permission handling and returns the successful result with its native call ID", async () => {
    const sendStreamingMessage = vi
      .fn<SendStreamingMessage>()
      .mockResolvedValueOnce(envelope)
      .mockResolvedValueOnce("Created note.txt.");
    let finishTool!: (result: Awaited<ReturnType<ToolHandler>>) => void;
    const handleToolCallRequest = vi.fn<ToolHandler>().mockImplementation(
      () =>
        new Promise((resolve) => {
          finishTool = resolve;
        })
    );
    const { handler, saved, saveCurrentConversation } = makeHandler(
      sendStreamingMessage,
      handleToolCallRequest
    );

    const pending = handler("write a file named note.txt");
    await vi.waitFor(() =>
      expect(handleToolCallRequest).toHaveBeenCalledOnce()
    );
    expect(handleToolCallRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        callId,
        serverName: "filesystem",
        tool: "write_file",
        arguments: args,
      })
    );
    expect(sendStreamingMessage).toHaveBeenCalledTimes(1);
    expect(saved.some((message) => message.toolResult)).toBe(false);
    finishTool({
      success: true,
      data: {
        content: [{ type: "text", text: "Successfully wrote note.txt" }],
      },
    });
    await pending;

    expect(sendStreamingMessage).toHaveBeenCalledTimes(2);
    expect(sendStreamingMessage.mock.calls[1]![0]).toContain(
      "Successfully wrote note.txt"
    );
    expect(
      saved.find((message) => message.toolResult)?.toolResult
    ).toMatchObject({
      tool: "write_file",
      serverName: "filesystem",
      target: args.path,
      success: true,
    });
    expect(saved.at(-1)).toMatchObject({
      role: "assistant",
      content: "Created note.txt.",
    });
    // Once after the first tool round, so a long turn is never all unsaved,
    // and once at the end
    expect(saveCurrentConversation).toHaveBeenCalledTimes(2);
  });

  it("returns a permission denial to the same native call and preserves the blocked result", async () => {
    const sendStreamingMessage = vi
      .fn<SendStreamingMessage>()
      .mockResolvedValueOnce(envelope)
      .mockResolvedValueOnce(
        "Permission was denied. The file was not changed."
      );
    const handleToolCallRequest = vi
      .fn<ToolHandler>()
      .mockImplementation(async () => ({
        success: false,
        blocked: true,
        error: "Permission denied by user; write_file was not run.",
      }));
    const { handler, saved } = makeHandler(
      sendStreamingMessage,
      handleToolCallRequest
    );

    await handler("write a file named note.txt");

    expect(handleToolCallRequest).toHaveBeenCalledOnce();
    expect(handleToolCallRequest).toHaveBeenCalledWith(
      expect.objectContaining({ callId, tool: "write_file", arguments: args })
    );
    expect(sendStreamingMessage).toHaveBeenCalledTimes(2);
    expect(sendStreamingMessage.mock.calls[1]![0]).toContain(
      "Permission denied by user; write_file was not run."
    );
    expect(
      saved.find((message) => message.toolResult)?.toolResult
    ).toMatchObject({
      tool: "write_file",
      success: false,
      blocked: true,
    });
    expect(saved.at(-1)?.content).toBe(
      "Permission was denied. The file was not changed."
    );
  });

  it("accepts a native envelope after a refusal retry without imposing XML call instructions", async () => {
    const sendStreamingMessage = vi
      .fn<SendStreamingMessage>()
      .mockResolvedValueOnce("I don't have direct access to your computer.")
      .mockResolvedValueOnce(envelope)
      .mockResolvedValueOnce("Created note.txt.");
    const handleToolCallRequest = vi.fn<ToolHandler>().mockResolvedValue({
      success: true,
      data: "Successfully wrote note.txt",
    });
    const { handler } = makeHandler(
      sendStreamingMessage,
      handleToolCallRequest
    );

    await handler("write a file named note.txt");

    expect(sendStreamingMessage).toHaveBeenCalledTimes(3);
    expect(handleToolCallRequest).toHaveBeenCalledOnce();
    for (const [prompt] of sendStreamingMessage.mock.calls.slice(0, 2)) {
      expect(prompt).toContain(
        "tool-call format provided in your instructions"
      );
      expect(prompt).not.toMatch(/XML|<\/?tool_call\b|<server>|<arguments>/i);
    }
    expect(sendStreamingMessage.mock.calls[2]![0]).toContain(
      "Successfully wrote note.txt"
    );
  });
});
