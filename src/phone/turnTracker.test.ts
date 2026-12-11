import { describe, expect, it } from "vitest";
import type { PcFrame } from "../../electron/gateway/protocol";
import { TurnTracker, type TurnSnapshot } from "./turnTracker";
import { toPhoneMessages, toolLabel, type SavedMessage } from "./chatView";

const at = "2026-12-09T20:00:00.000Z";
const user = (id: string, content: string): SavedMessage => ({
  id,
  role: "user",
  content,
  timestamp: at,
});
const reply = (id: string, content: string, tokens?: number): SavedMessage => ({
  id,
  role: "assistant",
  content,
  timestamp: at,
  ...(tokens
    ? { stats: { outputTokens: tokens, tokensPerSecond: 41.23 } }
    : {}),
});
const result = (
  id: string,
  tool: string,
  target?: string,
  success = true
): SavedMessage => ({
  id,
  role: "user",
  content: "(tool output)",
  timestamp: at,
  toolResult: { tool, success, ...(target ? { target } : {}) },
});

function track() {
  const frames: PcFrame[] = [];
  const t = new TurnTracker("t1", (f) => frames.push(f));
  const snap = (s: Partial<TurnSnapshot>): TurnSnapshot => ({
    messages: [],
    streaming: "",
    runningTool: null,
    pending: null,
    ...s,
  });
  return { frames, t, snap };
}

describe("TurnTracker", () => {
  it("streams appended text as deltas, batched per flush", () => {
    const { frames, t, snap } = track();
    t.update(snap({ streaming: "Your model" }));
    t.update(snap({ streaming: "Your model folder" }));
    t.flushText();
    t.update(snap({ streaming: "Your model folder is big" }));
    t.flushText();
    t.flushText(); // nothing new
    expect(frames).toEqual([
      { type: "turn.token", turnId: "t1", seq: 0, text: "Your model folder" },
      { type: "turn.token", turnId: "t1", seq: 1, text: " is big" },
    ]);
  });

  it("replaces the text when the desktop rewrites it", () => {
    const { frames, t, snap } = track();
    t.update(snap({ streaming: "Checking the C drive" }));
    t.flushText();
    t.update(snap({ messages: [reply("a1", "Checking the D drive.")] }));
    t.flushText();
    expect(frames[1]).toEqual({
      type: "turn.token",
      turnId: "t1",
      seq: 1,
      text: "Checking the D drive.",
      reset: true,
    });
  });

  it("reports a running tool, then its result under the same id", () => {
    const { frames, t, snap } = track();
    t.update(
      snap({ runningTool: { tool: "measure_folder", target: "D:\\AIMODELS" } })
    );
    t.update(
      snap({
        runningTool: null,
        messages: [result("r1", "measure_folder", "D:\\AIMODELS")],
      })
    );
    expect(frames).toEqual([
      {
        type: "turn.tool",
        turnId: "t1",
        tool: {
          toolCallId: "t1-tool1",
          name: "measure_folder",
          label: "Measuring D:\\AIMODELS",
          state: "running",
        },
      },
      {
        type: "turn.tool",
        turnId: "t1",
        tool: {
          toolCallId: "t1-tool1",
          name: "measure_folder",
          label: "Measure D:\\AIMODELS",
          state: "done",
        },
      },
    ]);
  });

  it("reports a fast tool it never saw running", () => {
    const { frames, t, snap } = track();
    t.update(
      snap({ messages: [result("r1", "read_file", "C:\\a.txt", false)] })
    );
    expect(frames).toEqual([
      {
        type: "turn.tool",
        turnId: "t1",
        tool: {
          toolCallId: "r1",
          name: "read_file",
          label: "Read C:\\a.txt",
          state: "failed",
        },
      },
    ]);
  });

  it("sends text before the tool step that followed it", () => {
    const { frames, t, snap } = track();
    t.update(snap({ streaming: "Let me look." }));
    t.update(
      snap({
        messages: [reply("a1", "Let me look.")],
        runningTool: { tool: "list_directory", target: "D:\\" },
      })
    );
    expect(frames.map((f) => f.type)).toEqual(["turn.token", "turn.tool"]);
  });

  it("opens an approval and closes it with who answered", () => {
    const { frames, t, snap } = track();
    const pending = {
      toolName: "run_command",
      command: "Remove-Item D:\\tmp\\*.log",
      commandReason: "Deletes the old logs.",
      warnings: [{ text: "Can't be undone" }],
    };
    t.update(snap({ pending }));
    t.update(snap({ pending })); // the same prompt again: nothing new
    expect(t.approvalId).toBe("t1-approval1");
    t.noteDecision("allow_once", "phone");
    t.update(snap({ pending: null }));
    expect(frames).toEqual([
      {
        type: "turn.approval",
        turnId: "t1",
        approvalId: "t1-approval1",
        toolCallId: "t1-asks1",
        kind: "command",
        title: "Run this command?",
        detail: "Remove-Item D:\\tmp\\*.log",
        reason: "Deletes the old logs.",
        warnings: ["Can't be undone"],
      },
      {
        type: "turn.approval.closed",
        approvalId: "t1-approval1",
        decision: "allow_once",
        by: "phone",
      },
    ]);
  });

  it("ends with the last text, an expired prompt, and the reply's stats", () => {
    const { frames, t, snap } = track();
    t.update(
      snap({
        pending: {
          toolName: "write_file",
          targetPath: "C:\\a.txt",
          proposed: "hi",
        },
      })
    );
    t.end(
      snap({ messages: [user("u1", "go"), reply("a1", "Done.", 120)] }),
      "stopped",
      { title: "Files" }
    );
    expect(frames.slice(1)).toEqual([
      { type: "turn.token", turnId: "t1", seq: 0, text: "Done." },
      {
        type: "turn.approval.closed",
        approvalId: "t1-approval1",
        decision: "expired",
        by: "system",
      },
      {
        type: "turn.ended",
        turnId: "t1",
        outcome: "stopped",
        stats: { tokens: 120, tokensPerSecond: 41.2 },
        title: "Files",
      },
    ]);
  });
});

describe("chat view", () => {
  it("folds tool results into the reply between two user messages", () => {
    const out = toPhoneMessages([
      user("u1", "What's big on D?"),
      reply("a1", "Checking."),
      result("r1", "list_directory", "D:\\"),
      result("r2", "measure_folder", "D:\\AIMODELS"),
      reply("a2", "AIMODELS is.", 50),
      user("u2", "Thanks"),
      result("r3", "read_file", "C:\\x"),
    ]);
    expect(out).toEqual([
      { id: "u1", role: "user", text: "What's big on D?", createdAt: at },
      {
        id: "a1",
        role: "assistant",
        text: "Checking.\n\nAIMODELS is.",
        createdAt: at,
        tools: [
          {
            toolCallId: "r1",
            name: "list_directory",
            label: "List D:\\",
            state: "done",
          },
          {
            toolCallId: "r2",
            name: "measure_folder",
            label: "Measure D:\\AIMODELS",
            state: "done",
          },
        ],
        stats: { tokens: 50, tokensPerSecond: 41.2 },
      },
      { id: "u2", role: "user", text: "Thanks", createdAt: at },
      {
        id: "r3-steps",
        role: "assistant",
        text: "",
        createdAt: at,
        tools: [
          {
            toolCallId: "r3",
            name: "read_file",
            label: "Read C:\\x",
            state: "done",
          },
        ],
      },
    ]);
  });

  it("labels unknown and connector tools in plain words", () => {
    expect(toolLabel("github__create_issue", undefined, false)).toBe(
      "Create issue"
    );
    expect(toolLabel("web_search", "llama.cpp release", true)).toBe(
      "Searching the web for llama.cpp release"
    );
  });
});

describe("tool call markup", () => {
  const call =
    '<tool_call> web web_search {"query":"science papers per year"} </tool_call>';

  it("never reaches the phone as reply text, finished or still streaming", () => {
    const text = TurnTracker.replyText({
      messages: [reply("a1", `Let me search first.\n\n${call}`)],
      streaming:
        'Good sources found.\n\n<tool_call> web fetch_page {"url":"https://ex',
    });
    expect(text).toBe("Let me search first.\n\nGood sources found.");
  });

  it("is left out of a chat reopened from history", () => {
    const out = toPhoneMessages([
      user("u1", "Graph it"),
      reply("a1", `Searching.\n${call}`),
      reply("a2", "Here it is."),
    ]);
    expect(out[1]?.text).toBe("Searching.\n\nHere it is.");
  });
});
