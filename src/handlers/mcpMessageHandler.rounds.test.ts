import { describe, expect, it, vi } from "vitest";
import { processMCPToolCalls, unrunToolCallsNote } from "./mcpMessageHandler";
import type { Message } from "../hooks/useLlama";

describe("multi-round tool chaining", () => {
  const call = (tool: string, args: string) =>
    `<tool_call>
  <server>filesystem</server>
  <tool>${tool}</tool>
  <arguments>${args}</arguments>
  </tool_call>`;

  it("executes a follow-up tool call found in the continuation reply", async () => {
    const assistantMessage: Message = {
      id: "assistant-chain",
      role: "assistant",
      content: call("list_directory", '{"path":"C:/Users/me/Desktop"}'),
      timestamp: new Date(),
    };

    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: { content: "ok" } });
    const addMessage = vi.fn();

    // The model answers the first result with another tool call, then plain text
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(
        call("read_file", '{"path":"C:/Users/me/Desktop/test.txt"}')
      )
      .mockResolvedValueOnce("The file says hello. Nothing looks wrong.");

    const handled = await processMCPToolCalls(assistantMessage, {
      onToolCallDetected,
      addMessage,
      continueConversation,
    });

    expect(handled).toBe(true);
    expect(onToolCallDetected).toHaveBeenCalledTimes(2);
    expect(onToolCallDetected.mock.calls[0]?.[0]?.tool).toBe("list_directory");
    expect(onToolCallDetected.mock.calls[1]?.[0]?.tool).toBe("read_file");
    expect(continueConversation).toHaveBeenCalledTimes(2);
  });

  describe("an empty reply after the tool results", () => {
    const assistantMessage: Message = {
      id: "assistant-empty",
      role: "assistant",
      content: call("create_directory", '{"path":"C:/Users/me/Desktop/a"}'),
      timestamp: new Date(),
    };
    const ran = () =>
      vi.fn().mockResolvedValue({ success: true, data: { content: "ok" } });

    it("is asked about once, and the answer carries on (2026-11-16)", async () => {
      const addMessage = vi.fn();
      const continueConversation = vi
        .fn()
        .mockResolvedValueOnce("\n\n")
        .mockResolvedValueOnce(
          call("create_directory", '{"path":"C:/Users/me/Desktop/b"}')
        )
        .mockResolvedValueOnce("Both folders are made.");

      await processMCPToolCalls(assistantMessage, {
        onToolCallDetected: ran(),
        addMessage,
        continueConversation,
        retryEmptyReply: true,
      });

      expect(continueConversation).toHaveBeenCalledTimes(3);
      expect(continueConversation.mock.calls[1]?.[0]).toMatch(/empty/i);
      expect(addMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ resumable: true })
      );
    });

    it("says so, with Continue, when it is empty again", async () => {
      const addMessage = vi.fn();
      const continueConversation = vi.fn().mockResolvedValue("");

      await processMCPToolCalls(assistantMessage, {
        onToolCallDetected: ran(),
        addMessage,
        continueConversation,
        retryEmptyReply: true,
      });

      expect(continueConversation).toHaveBeenCalledTimes(2);
      expect(addMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          role: "assistant",
          resumable: true,
          content: expect.stringContaining("empty reply"),
        })
      );
    });
  });

  it("stops at the round cap instead of looping forever", async () => {
    const assistantMessage: Message = {
      id: "assistant-loop",
      role: "assistant",
      content: call("list_directory", '{"path":"C:/Users/me/Desktop"}'),
      timestamp: new Date(),
    };

    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: {} });
    const addMessage = vi.fn();
    // A model that never stops asking for tools
    const continueConversation = vi
      .fn()
      .mockResolvedValue(
        call("list_directory", '{"path":"C:/Users/me/Desktop"}')
      );

    await processMCPToolCalls(assistantMessage, {
      onToolCallDetected,
      addMessage,
      continueConversation,
      maxToolRounds: 3,
    });

    // The loop still ends at the cap. The identical call itself runs only
    // once; the repeats are answered from earlier in the turn.
    expect(continueConversation).toHaveBeenCalledTimes(3);
    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
  });

  it("tells the model to stop calling tools on the final round", async () => {
    const assistantMessage: Message = {
      id: "assistant-final",
      role: "assistant",
      content: call("list_directory", '{"path":"C:/Users/me/Desktop"}'),
      timestamp: new Date(),
    };

    const continueConversation = vi.fn().mockResolvedValue("done");

    await processMCPToolCalls(assistantMessage, {
      onToolCallDetected: vi.fn().mockResolvedValue({ success: true }),
      addMessage: vi.fn(),
      continueConversation,
      maxToolRounds: 1,
    });

    const prompt = continueConversation.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("reached the tool call limit");
  });

  it("says so when the round limit stops a call from running", async () => {
    const assistantMessage: Message = {
      id: "assistant-limit",
      role: "assistant",
      content: call("list_directory", '{"path":"C:/Users/me/Desktop"}'),
      timestamp: new Date(),
    };
    const addMessage = vi.fn();

    await processMCPToolCalls(assistantMessage, {
      onToolCallDetected: vi.fn().mockResolvedValue({ success: true }),
      addMessage,
      continueConversation: vi
        .fn()
        .mockResolvedValue(
          call("write_file", '{"path":"a.txt","content":"x"}')
        ),
      maxToolRounds: 1,
    });

    const notice = addMessage.mock.calls.at(-1)?.[0] as Message;
    expect(notice.role).toBe("assistant");
    expect(notice.content).toContain("write_file");
    expect(notice.content).toContain("Continue");
    expect(notice.resumable).toBe(true);
    // Kept so the next prompt can tell the model the call never happened
    expect(notice.unrunToolCalls).toEqual(["write_file a.txt"]);
    expect(unrunToolCallsNote(notice.unrunToolCalls!)).toContain(
      "never executed"
    );
  });

  it("keeps researching past any fixed cap while each round finds something new", async () => {
    let n = 0;
    const continueConversation = vi.fn(async () =>
      ++n < 25 ? call("search", `{"query":"q${n}"}`) : "Here is what I found."
    );
    const addMessage = vi.fn();

    await processMCPToolCalls(
      {
        id: "assistant-research",
        role: "assistant",
        content: call("search", '{"query":"q0"}'),
        timestamp: new Date(),
      },
      {
        onToolCallDetected: vi.fn().mockResolvedValue({ success: true }),
        addMessage,
        continueConversation,
        maxToolRounds: Infinity,
        progressCheckEvery: 10,
      }
    );

    expect(continueConversation).toHaveBeenCalledTimes(25);
    const notices = addMessage.mock.calls
      .map(([message]) => message as Message)
      .filter((message) => message.role === "assistant");
    expect(notices).toEqual([]);
  });

  it("pauses at a check when the last rounds found nothing new", async () => {
    let n = 0;
    const continueConversation = vi.fn(async () =>
      call("fetch_page", `{"url":"https://example.com/${++n}"}`)
    );
    const addMessage = vi.fn();

    await processMCPToolCalls(
      {
        id: "assistant-circles",
        role: "assistant",
        content: call("fetch_page", '{"url":"https://example.com/0"}'),
        timestamp: new Date(),
      },
      {
        // Every page fails: rounds go by with no new result
        onToolCallDetected: vi
          .fn()
          .mockResolvedValue({ success: false, error: "404" }),
        addMessage,
        continueConversation,
        maxToolRounds: Infinity,
        progressCheckEvery: 10,
      }
    );

    expect(continueConversation).toHaveBeenCalledTimes(10);
    const notice = addMessage.mock.calls.at(-1)?.[0] as Message;
    expect(notice.content).toContain("Paused after 10 rounds");
    expect(notice.resumable).toBe(true);
    expect(notice.unrunToolCalls).toEqual([
      "fetch_page https://example.com/10",
    ]);
  });

  it("shows the file's closest lines when an edit finds no exact match", async () => {
    const addMessage = vi.fn();
    const readFile = vi
      .fn()
      .mockResolvedValue("# List\n| 📍 Long Island | N/A | Local\n- Water");
    await processMCPToolCalls(
      {
        id: "assistant-miss",
        role: "assistant",
        content: call(
          "edit_file",
          '{"path":"/p/a.md","edits":[{"oldText":"| 📍 Long Island | N/A | Local |","newText":"x"}]}'
        ),
        timestamp: new Date(),
      },
      {
        onToolCallDetected: vi.fn().mockResolvedValue({
          success: false,
          error: "Could not find exact match for edit: | 📍 Long Island",
        }),
        addMessage,
        continueConversation: vi.fn().mockResolvedValue("ok"),
        readFile,
      }
    );
    expect(readFile).toHaveBeenCalledWith("/p/a.md");
    const result = (addMessage.mock.calls[0]?.[0] as Message).content;
    expect(result).toContain("at line 2");
    expect(result).toContain("BEGIN\n| 📍 Long Island | N/A | Local\nEND");
  });
});
