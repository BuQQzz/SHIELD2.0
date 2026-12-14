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

  it("stops a cloud model's repeats when the user says stop", async () => {
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "a.md" });
    const continueConversation = vi.fn().mockResolvedValue(listing);
    const added: { content: string }[] = [];

    await processMCPToolCalls(
      { id: "d", role: "assistant", content: listing, timestamp: new Date() },
      {
        onToolCallDetected,
        addMessage: (message) => added.push(message),
        continueConversation,
        confirmRepeat: vi.fn().mockResolvedValue(false),
      }
    );

    expect(continueConversation).toHaveBeenCalledTimes(3);
    expect(added.at(-1)?.content).toContain(
      "you stopped the model repeating the same step"
    );
  });

  // Live (2026-10-25): the same delegate call three times after a run that
  // changed nothing, each answered with the same cached report
  it("answers a repeated delegation with what to do, not the old report", async () => {
    const delegate = call("delegate", '{"role":"coder","task":"fix calc.py"}');
    const onToolCallDetected = vi.fn().mockResolvedValue({
      success: true,
      data: "[coder · DONE · 2 steps] files: none changed",
      changed: false,
    });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(delegate)
      .mockResolvedValueOnce("I could not make the change.");

    await processMCPToolCalls(
      { id: "d", role: "assistant", content: delegate, timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    const second = continueConversation.mock.calls[1]?.[0] as string;
    expect(second).toContain("already gave the coder exactly this task");
    expect(second).toContain("what the agent lacked");
    expect(second).not.toContain("files: none changed");
  });

  // delegate counts as read-only, but its agent may change files: a tester
  // sent the same task after a coder's fix has to run again
  it("runs a repeated call again after a delegation changed something", async () => {
    const test = call("delegate", '{"role":"tester","task":"run the tests"}');
    const fix = call("delegate", '{"role":"coder","task":"fix calc.py"}');
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "report", changed: true });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(fix)
      .mockResolvedValueOnce(test)
      .mockResolvedValueOnce("The tests pass now.");

    await processMCPToolCalls(
      { id: "t", role: "assistant", content: test, timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(3);
  });

  // A rewrite SHIELD sends back once has to go through when sent again
  it("does not answer a call sent back before it ran from memory", async () => {
    const write = call("write_file", '{"path":"C:/a.js","content":"x"}');
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValueOnce({
        success: false,
        error: "Not run: C:/a.js already exists (9,000 characters).",
      })
      .mockResolvedValueOnce({ success: true, data: "Successfully wrote" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(write)
      .mockResolvedValueOnce("Rewrote a.js.");

    await processMCPToolCalls(
      { id: "b1", role: "assistant", content: write, timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(2);
  });

  it("still ends the turn when the same call keeps being sent back", async () => {
    const write = call("write_file", '{"path":"C:/a.js","content":"x"}');
    const onToolCallDetected = vi.fn().mockResolvedValue({
      success: false,
      error: "Not run: the text you sent is SHIELD's note",
    });
    const continueConversation = vi.fn().mockResolvedValue(write);
    const added: { content: string }[] = [];

    await processMCPToolCalls(
      { id: "b2", role: "assistant", content: write, timestamp: new Date() },
      {
        onToolCallDetected,
        addMessage: (message) => added.push(message),
        continueConversation,
      }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(3);
    expect(added.at(-1)?.content).toContain("kept repeating the same step");
  });

  // An orchestrator sent one unreadable delegate call eleven times, 2026-10-22
  it("ends the turn when the same unreadable call keeps coming", async () => {
    // A task string cut off in the middle: no repair can close it
    const bad =
      '<tool_call>\n<server>agents</server>\n<tool>delegate</tool>\n<arguments>{"role":"coder" "task":"Fix it"}</arguments>\n</tool_call>';
    const onToolCallDetected = vi.fn();
    const continueConversation = vi.fn().mockResolvedValue(bad);
    const added: { content: string }[] = [];

    await processMCPToolCalls(
      { id: "u1", role: "assistant", content: bad, timestamp: new Date() },
      {
        onToolCallDetected,
        addMessage: (message) => added.push(message),
        continueConversation,
      }
    );

    expect(onToolCallDetected).not.toHaveBeenCalled();
    expect(continueConversation).toHaveBeenCalledTimes(2);
    expect(added.at(-1)?.content).toContain(
      "kept sending a delegate call that could not be read"
    );
  });

  it("runs a read again after something changed", async () => {
    const read = call("read_file", '{"path":"C:/a.txt"}');
    const write = call("write_file", '{"path":"C:/a.txt","content":"new"}');
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "ok" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(write)
      .mockResolvedValueOnce(read)
      .mockResolvedValueOnce("Updated and verified.");

    await processMCPToolCalls(
      { id: "b", role: "assistant", content: read, timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    const tools = onToolCallDetected.mock.calls.map((c) => c[0]?.tool);
    expect(tools).toEqual(["read_file", "write_file", "read_file"]);
  });

  it("does not ask again for a call the user already denied", async () => {
    const write = call("write_file", '{"path":"C:/r.txt","content":"x"}');
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: false, blocked: true, error: "denied" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(write)
      .mockResolvedValueOnce("I couldn't create it; permission was denied.");

    await processMCPToolCalls(
      { id: "c", role: "assistant", content: write, timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    const repeat = continueConversation.mock.calls[1]?.[0] as string;
    expect(repeat).toContain("already refused");
    expect(repeat).toContain("denied");
    expect(repeat).not.toContain("result you already have");
  });

  // Seen in the app, 2026-09-27: told to "use the result you already have"
  // after a failed edit, Qwen3-Coder reported the fix as applied.
  it("reports a repeated failed call as failed", async () => {
    const edit = call(
      "edit_file",
      '{"path":"C:/set-radio.ps1","edits":[{"oldText":"a","newText":"b"}]}'
    );
    const onToolCallDetected = vi.fn().mockResolvedValue({
      success: false,
      error: "Could not find exact match for edit",
    });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(edit)
      .mockResolvedValueOnce("The change was not made.");

    await processMCPToolCalls(
      { id: "d", role: "assistant", content: edit, timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    const repeat = continueConversation.mock.calls[1]?.[0] as string;
    expect(repeat).toContain("already failed");
    expect(repeat).toContain("Could not find exact match");
    expect(repeat).toContain("tell the user this change was not made");
    expect(repeat).not.toContain("result you already have");
  });

  it("does not ask again for a call the user declined", async () => {
    const write = call("write_file", '{"path":"C:/r.txt","content":"x"}');
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: false, error: "User denied permission" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(write)
      .mockResolvedValueOnce("I did not create it.");

    await processMCPToolCalls(
      { id: "e", role: "assistant", content: write, timestamp: new Date() },
      { onToolCallDetected, addMessage: vi.fn(), continueConversation }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    const repeat = continueConversation.mock.calls[1]?.[0] as string;
    expect(repeat).toContain("already declined");
    expect(repeat).toContain("tell the user it was not done");
  });
});

describe("large results and repeats", () => {
  const read = `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"C:/p/index.html"}</arguments>\n</tool_call>`;
  const bigFile = { content: [{ type: "text", text: "z".repeat(33846) }] };

  it("cuts a result to the budget before the model sees it", async () => {
    const continueConversation = vi.fn().mockResolvedValueOnce("Done.");
    await processMCPToolCalls(
      { id: "b1", role: "assistant", content: read, timestamp: new Date() },
      {
        onToolCallDetected: vi
          .fn()
          .mockResolvedValue({ success: true, data: bigFile }),
        addMessage: vi.fn(),
        continueConversation,
        maxResultChars: 8601,
      }
    );
    const sent = continueConversation.mock.calls[0]?.[0] as string;
    expect(sent.length).toBeLessThan(10_000);
    expect(sent).toContain("[Truncated:");
  });

  it("does not resend a large result when the call is repeated", async () => {
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(read)
      .mockResolvedValueOnce("Here is the rewrite.");
    await processMCPToolCalls(
      { id: "b2", role: "assistant", content: read, timestamp: new Date() },
      {
        onToolCallDetected: vi
          .fn()
          .mockResolvedValue({ success: true, data: bigFile }),
        addMessage: vi.fn(),
        continueConversation,
        maxResultChars: 8601,
      }
    );
    const repeat = continueConversation.mock.calls[1]?.[0] as string;
    expect(repeat).toContain("its result is not repeated");
    expect(repeat).not.toContain("zzzz");
  });
});
