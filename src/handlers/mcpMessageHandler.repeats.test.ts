import { describe, expect, it, vi } from "vitest";
import { processMCPToolCalls } from "./mcpMessageHandler";

describe("repeated calls within a turn", () => {
  const call = (tool: string, args: string) =>
    `<tool_call>
  <server>filesystem</server>
  <tool>${tool}</tool>
  <arguments>${args}</arguments>
  </tool_call>`;

  const listing = call("list_directory", '{"path":"C:/notes"}');

  it("answers an identical repeat without running it again", async () => {
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "a.md" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(listing)
      .mockResolvedValueOnce("There is one file, a.md.");

    await processMCPToolCalls(
      { id: "a", role: "assistant", content: listing, timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    const second = continueConversation.mock.calls[1]?.[0] as string;
    expect(second).toContain("already made this exact call");
    expect(second).toContain("a.md");
  });

  it("keeps an edit that made no text changes from clearing earlier results", async () => {
    const read = call("read_text_file", '{"path":"C:/p/ranges.mjs"}');
    const edit = call(
      "edit_file",
      JSON.stringify({
        path: "C:/p/ranges.mjs",
        edits: [{ oldText: "export {};\n", newText: "export {};\r\n" }],
      })
    );
    const diff = [
      "```diff",
      "Index: C:/p/ranges.mjs",
      "===================================================================",
      "--- C:/p/ranges.mjs\toriginal",
      "+++ C:/p/ranges.mjs\tmodified",
      "```\n\n",
    ].join("\n");
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValueOnce({ success: true, data: "export {};\n" })
      .mockResolvedValueOnce({
        success: true,
        data: {
          content: [{ type: "text", text: diff }],
          structuredContent: { content: diff },
        },
      });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(edit)
      .mockResolvedValueOnce(read)
      .mockResolvedValueOnce(edit)
      .mockResolvedValueOnce("The edit left the code as it was.");

    await processMCPToolCalls(
      {
        id: "no-change",
        role: "assistant",
        content: read,
        timestamp: new Date(),
      },
      {
        onToolCallDetected,
        addMessage: vi.fn(),
        continueConversation,
        remindToRun: true,
      }
    );

    expect(
      onToolCallDetected.mock.calls.map(([request]) => request.tool)
    ).toEqual(["read_text_file", "edit_file"]);
    expect(continueConversation).toHaveBeenCalledTimes(4);
    expect(continueConversation.mock.calls[1]?.[0]).toContain(
      "The edit made no text changes."
    );
    expect(continueConversation.mock.calls[3]?.[0]).toContain(
      "it was not run again"
    );
  });

  it("ends the turn when the model keeps repeating a call", async () => {
    // Gemma, thinking off: one mistyped listing, 20 times (2026-09-26)
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: false, error: "Access denied" });
    const continueConversation = vi.fn().mockResolvedValue(listing);
    const added: { content: string }[] = [];

    await processMCPToolCalls(
      { id: "s", role: "assistant", content: listing, timestamp: new Date() },
      {
        onToolCallDetected,
        addMessage: (message) => added.push(message),
        continueConversation,
      }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    // The first call, then three answers from memory: the model is not
    // asked a fourth time
    expect(continueConversation).toHaveBeenCalledTimes(3);
    expect(added.at(-1)?.content).toContain(
      "kept repeating the same step (list_directory C:/notes)"
    );
  });

  it("asks before stopping a cloud model's repeats, and runs the call again when allowed", async () => {
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "server not up yet" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(listing)
      .mockResolvedValueOnce(listing)
      .mockResolvedValueOnce(listing)
      .mockResolvedValueOnce(listing)
      .mockResolvedValueOnce("It is up now.");
    const confirmRepeat = vi.fn().mockResolvedValue(true);

    await processMCPToolCalls(
      { id: "c", role: "assistant", content: listing, timestamp: new Date() },
      {
        onToolCallDetected,
        addMessage: vi.fn(),
        continueConversation,
        confirmRepeat,
      }
    );

    expect(confirmRepeat).toHaveBeenCalledWith("list_directory C:/notes");
    // The first run, three answers from memory, then allowed: the next
    // repeat ran for real
    expect(continueConversation).toHaveBeenCalledTimes(5);
    expect(onToolCallDetected).toHaveBeenCalledTimes(2);
  });

  it("counts calls since the last file change for the idle check", async () => {
    const read = (n: number) =>
      call("read_text_file", JSON.stringify({ path: `C:/notes/${n}.md` }));
    const write = call(
      "write_file",
      JSON.stringify({ path: "C:/notes/x.md", content: "x" })
    );
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "text" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(read(2))
      .mockResolvedValueOnce(write)
      .mockResolvedValueOnce(read(3))
      .mockResolvedValueOnce("Done.");
    const seen: number[] = [];
    // Said no to at the fourth check, after read 3
    const checkIdle = vi.fn(async (calls: number) => {
      seen.push(calls);
      return seen.length < 4;
    });
    const added: { content: string }[] = [];

    await processMCPToolCalls(
      { id: "i", role: "assistant", content: read(1), timestamp: new Date() },
      {
        onToolCallDetected,
        addMessage: (message) => added.push(message),
        continueConversation,
        checkIdle,
      }
    );

    // read 1, read 2, the write (count back to 0), read 3
    expect(seen).toEqual([1, 2, 0, 1]);
    expect(added.at(-1)?.content).toContain(
      "made 1 tool calls without changing a file"
    );
  });

  it("asks a cloud model again for each announced step it then makes", async () => {
    const step = (n: number) =>
      call("read_text_file", JSON.stringify({ path: `C:/notes/${n}.md` }));
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "text" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce("Step 2 — read the next file:")
      .mockResolvedValueOnce(step(2))
      .mockResolvedValueOnce("Step 3 — read the last file:")
      .mockResolvedValueOnce(step(3))
      .mockResolvedValueOnce("Done.");

    await processMCPToolCalls(
      { id: "a", role: "assistant", content: step(1), timestamp: new Date() },
      {
        onToolCallDetected,
        addMessage: vi.fn(),
        continueConversation,
        actNowEachStall: true,
      }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(3);
  });

  it("asks a local model only once per turn", async () => {
    const step = (n: number) =>
      call("read_text_file", JSON.stringify({ path: `C:/notes/${n}.md` }));
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "text" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce("Step 2 — read the next file:")
      .mockResolvedValueOnce(step(2))
      .mockResolvedValueOnce("Step 3 — read the last file:");

    await processMCPToolCalls(
      { id: "b", role: "assistant", content: step(1), timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(2);
  });

  it("stops before the next round when the user stops at the spend limit", async () => {
    const read = call("read_text_file", '{"path":"C:/notes/a.md"}');
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "text" });
    const continueConversation = vi.fn().mockResolvedValue(read);
    const added: { content: string }[] = [];
    const checkSpend = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await processMCPToolCalls(
      { id: "e", role: "assistant", content: listing, timestamp: new Date() },
      {
        onToolCallDetected,
        addMessage: (message) => added.push(message),
        continueConversation,
        checkSpend,
      }
    );

    expect(checkSpend).toHaveBeenCalledTimes(2);
    expect(continueConversation).toHaveBeenCalledTimes(1);
    expect(added.at(-1)?.content).toContain("Stopped at your spend limit");
  });
});
