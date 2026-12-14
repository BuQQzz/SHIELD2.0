import { describe, expect, it, vi } from "vitest";
import { processMCPToolCalls } from "./mcpMessageHandler";
import type { Message } from "../hooks/useLlama";

describe("multi-round tool chaining", () => {
  const call = (tool: string, args: string) =>
    `<tool_call>
  <server>filesystem</server>
  <tool>${tool}</tool>
  <arguments>${args}</arguments>
  </tool_call>`;

  it("runs a whole call even when the reply's text copied a removal note", async () => {
    const onToolCallDetected = vi.fn().mockResolvedValue({
      success: true,
      data: "a.md",
    });
    await processMCPToolCalls(
      {
        id: "assistant-noted",
        role: "assistant",
        content:
          'Let me check the folder:\n\n[SHILD removed from your context to save space: 247 characters of the call above. The call already ran.]\n\n<tool_call>\n<server>filesystem</server>\n<tool>list_directory</tool>\n<arguments>{"path":"/p"}</arguments>\n</tool_call>',
        timestamp: new Date(),
      },
      {
        onToolCallDetected,
        addMessage: vi.fn(),
        continueConversation: vi.fn().mockResolvedValue("ok"),
        maxToolRounds: 3,
      }
    );
    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
  });

  it("refuses a call whose arguments carry a removal note", async () => {
    const onToolCallDetected = vi.fn();
    const addMessage = vi.fn();
    await processMCPToolCalls(
      {
        id: "assistant-in-args",
        role: "assistant",
        content:
          '<tool_call>\n<server>terminal</server>\n<tool>run_command</tool>\n<arguments>{"command":"[SHIELD removed from your context to save space: 90 characters of the call above.]"}</arguments>\n</tool_call>',
        timestamp: new Date(),
      },
      {
        onToolCallDetected,
        addMessage,
        continueConversation: vi.fn().mockResolvedValue("ok"),
        maxToolRounds: 3,
      }
    );
    expect(onToolCallDetected).not.toHaveBeenCalled();
    expect((addMessage.mock.calls[0]?.[0] as Message).content).toContain(
      "copied one of SHIELD's notes"
    );
  });

  it("keeps going when a reply is cut off mid-call", async () => {
    const assistantMessage: Message = {
      id: "assistant-cut",
      role: "assistant",
      content: call("list_directory", '{"path":"."}'),
      timestamp: new Date(),
    };
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: {} });
    // Hits the token limit inside the arguments, then retries in parts
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(
        'Now let\'s enhance app.js:\n<tool_call>\n<server>filesystem</server>\n<tool>edit_file</tool>\n<arguments>{"path":"app.js","edits":[{"oldText":"class'
      )
      .mockResolvedValueOnce("It was too long for one reply.");

    await processMCPToolCalls(assistantMessage, {
      onToolCallDetected,
      addMessage: vi.fn(),
      continueConversation,
    });

    // The cut-off call never runs; the model hears why and gets another turn
    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    expect(continueConversation).toHaveBeenCalledTimes(2);
    const prompt = continueConversation.mock.calls[1]?.[0] as string;
    expect(prompt).toContain("cut off");
    expect(prompt).toContain("smaller steps");
    expect(prompt).not.toContain("valid JSON object");
  });

  it("reports a tool that answered with isError as a failure", async () => {
    const assistantMessage: Message = {
      id: "assistant-iserror",
      role: "assistant",
      content: call("edit_file", '{"path":"a.css","edits":[]}'),
      timestamp: new Date(),
    };
    const addMessage = vi.fn();
    const continueConversation = vi.fn().mockResolvedValue("ok");

    await processMCPToolCalls(assistantMessage, {
      onToolCallDetected: vi.fn().mockResolvedValue({
        success: true,
        data: {
          isError: true,
          content: [{ type: "text", text: "Input validation error" }],
        },
      }),
      addMessage,
      continueConversation,
    });

    const row = addMessage.mock.calls[0]?.[0] as Message;
    expect(row.toolResult?.success).toBe(false);
    const prompt = continueConversation.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("<error>Input validation error</error>");
  });

  it("tells the model how to fix an edit that did not match", async () => {
    const assistantMessage: Message = {
      id: "assistant-miss",
      role: "assistant",
      content: call(
        "edit_file",
        '{"path":"a.js","edits":[{"oldText":"x","newText":"y"}]}'
      ),
      timestamp: new Date(),
    };
    const continueConversation = vi.fn().mockResolvedValue("ok");

    await processMCPToolCalls(assistantMessage, {
      onToolCallDetected: vi.fn().mockResolvedValue({
        success: true,
        data: {
          isError: true,
          content: [
            { type: "text", text: "Could not find exact match for edit:\nx" },
          ],
        },
      }),
      addMessage: vi.fn(),
      continueConversation,
    });

    const prompt = continueConversation.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("Read the file with read_text_file first");
  });

  it("ends the turn when the user pressed Stop", async () => {
    const assistantMessage: Message = {
      id: "assistant-stop",
      role: "assistant",
      content: call("list_directory", '{"path":"."}'),
      timestamp: new Date(),
    };
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: {} });
    let stopped = false;
    // Stop pressed while this reply streamed; it ends mid-call
    const continueConversation = vi.fn().mockImplementation(async () => {
      stopped = true;
      return (
        call("read_file", '{"path":"a.txt"}') +
        '\n<tool_call>\n<tool>write_file</tool>\n<arguments>{"path":"b'
      );
    });

    await processMCPToolCalls(assistantMessage, {
      onToolCallDetected,
      addMessage: vi.fn(),
      continueConversation,
      isStopped: () => stopped,
    });

    // Nothing after the stop runs, and it is not reported as a cut-off
    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    expect(continueConversation).toHaveBeenCalledTimes(1);
  });

  it("adds no notice when the final reply is plain text", async () => {
    const assistantMessage: Message = {
      id: "assistant-limit-text",
      role: "assistant",
      content: call("list_directory", '{"path":"C:/Users/me/Desktop"}'),
      timestamp: new Date(),
    };
    const addMessage = vi.fn();

    await processMCPToolCalls(assistantMessage, {
      onToolCallDetected: vi.fn().mockResolvedValue({ success: true }),
      addMessage,
      continueConversation: vi.fn().mockResolvedValue("All done."),
      maxToolRounds: 1,
    });

    // Only the tool result
    expect(addMessage).toHaveBeenCalledTimes(1);
  });

  it("asks once for the call a reply announced after a result", async () => {
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: { content: "# Kit" } });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(
        "The file ends with the pet supplies. I'll append the new section at the end of the file."
      )
      .mockResolvedValueOnce(
        call("append_file", '{"path":"C:/a.md","content":"## LI"}')
      )
      .mockResolvedValueOnce("Added. Let me read it again to check.")
      .mockResolvedValueOnce("Unused");

    await processMCPToolCalls(
      {
        id: "assistant-announce",
        role: "assistant",
        content: call("read_text_file", '{"path":"C:/a.md"}'),
        timestamp: new Date(),
      },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected.mock.calls.map((c) => c[0]?.tool)).toEqual([
      "read_text_file",
      "append_file",
    ]);
    expect(continueConversation.mock.calls[1]?.[0]).toMatch(
      /made no tool call/
    );
    // Once per turn: the second announcement ends it
    expect(continueConversation).toHaveBeenCalledTimes(3);
  });

  it("leaves a closing answer after a result alone", async () => {
    const continueConversation = vi
      .fn()
      .mockResolvedValue(
        "The write was declined, so the file is unchanged. I'll let you know if anything else comes up. Let me know if you want another try."
      );

    await processMCPToolCalls(
      {
        id: "assistant-closing",
        role: "assistant",
        content: call("write_file", '{"path":"C:/a.md","content":"x"}'),
        timestamp: new Date(),
      },
      {
        onToolCallDetected: vi
          .fn()
          .mockResolvedValue({ success: false, error: "denied" }),
        addMessage: vi.fn(),
        continueConversation,
      }
    );

    expect(continueConversation).toHaveBeenCalledTimes(1);
  });
});

describe("multi-round tool chaining", () => {
  const call = (tool: string, args: string) =>
    `<tool_call>
  <server>filesystem</server>
  <tool>${tool}</tool>
  <arguments>${args}</arguments>
  </tool_call>`;

  it("does not continue when the reply is empty", async () => {
    const assistantMessage: Message = {
      id: "assistant-void",
      role: "assistant",
      content: call("list_directory", '{"path":"C:/Users/me/Desktop"}'),
      timestamp: new Date(),
    };

    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: {} });
    const continueConversation = vi.fn().mockResolvedValue(undefined);

    const handled = await processMCPToolCalls(assistantMessage, {
      onToolCallDetected,
      addMessage: vi.fn(),
      continueConversation,
    });

    expect(handled).toBe(true);
    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    expect(continueConversation).toHaveBeenCalledTimes(1);
  });
});

describe("calls with unreadable arguments", () => {
  it("returns an error to the model without running the tool", async () => {
    const assistantMessage: Message = {
      id: "assistant-bad-args",
      role: "assistant",
      content: `<tool_call>
<server>filesystem</server>
<tool>read_file</tool>
<arguments>{"path": "C:/a.txt",</arguments>
</tool_call>`,
      timestamp: new Date(),
    };

    const onToolCallDetected = vi.fn();
    const continueConversation = vi.fn();

    const handled = await processMCPToolCalls(assistantMessage, {
      onToolCallDetected,
      addMessage: vi.fn(),
      continueConversation,
    });

    expect(handled).toBe(true);
    expect(onToolCallDetected).not.toHaveBeenCalled();
    const continuation = continueConversation.mock.calls[0]?.[0] as string;
    expect(continuation).toContain("not valid JSON");
    expect(continuation).toContain("The call was not run");
  });
});
