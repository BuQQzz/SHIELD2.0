import { describe, expect, it } from "vitest";
import {
  keepCharsFor,
  restoreHistory,
  summariseOldest,
  type Capsule,
  type SavedMessage,
} from "./taskCapsule";
import { type HistoryEntry } from "./historyCompaction";

const call = (tool: string, args: Record<string, unknown>) =>
  `<tool_call>\n<server>filesystem</server>\n<tool>${tool}</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>`;

const result = (tool: string, body: string) =>
  `<tool_result trusted="false">\n<tool>${tool}</tool>\n<result>\n${body}\n</result>\n</tool_result>`;

const results = (...blocks: string[]) =>
  `You executed ${blocks.length} tool call(s). Here are the results:\n\n${blocks.join("\n\n")}\n\nIf you need another tool, call it now.`;

const user = (content: string): HistoryEntry => ({ role: "user", content });

const assistant = (content: string): HistoryEntry => ({
  role: "assistant",
  content,
});

describe("restoreHistory with a reply that came back empty", () => {
  it("leaves it out and joins what surrounds it", () => {
    const { history } = restoreHistory([
      { role: "user", content: "go" },
      { role: "assistant", content: "<tool_call>x</tool_call>" },
      { role: "user", content: "results" },
      { role: "assistant", content: "\n\n" },
      { role: "user", content: "continue" },
    ]);
    expect(history).toEqual([
      { role: "user", content: "go" },
      { role: "assistant", content: "<tool_call>x</tool_call>" },
      { role: "user", content: "results\n\ncontinue" },
    ]);
  });
});

describe("restoreHistory", () => {
  const capsule: Capsule = {
    requests: ["build a search page"],
    earlierRequests: 0,
    steps: [],
    earlierSteps: 0,
    note: "State: page built.",
  };
  const savedOn = (
    reply: string,
    modelHistory: HistoryEntry[],
    replacedEntries = 2
  ): SavedMessage => ({
    ...assistant(reply),
    capsule: { ...capsule, modelHistory, replacedEntries },
  });

  it("joins back-to-back messages of one role into one turn", () => {
    // One saved message per tool result, and the round-limit notice after
    // the model's last reply: the server refuses two assistant messages at
    // the end (2026-09-25)
    const { history, saved } = restoreHistory([
      user("read a and b"),
      assistant("calls"),
      user(result("read_text_file", "A")),
      user(result("read_text_file", "B")),
      assistant("Both are short."),
      assistant("Stopped after 20 rounds of tool calls."),
    ]);
    expect(history).toEqual([
      user("read a and b"),
      assistant("calls"),
      user(
        `${result("read_text_file", "A")}\n\n${result("read_text_file", "B")}`
      ),
      assistant("Both are short.\n\nStopped after 20 rounds of tool calls."),
    ]);
    expect(saved).toBeNull();
  });

  it("resumes from the exact kept model history, then the visible request and reply", () => {
    const modelHistory = [
      user("now style it"),
      assistant("Styled, shortened."),
    ];
    const { history, saved } = restoreHistory([
      user("build a search page"),
      assistant("Built it."),
      user("now style it"),
      assistant("Styled, with a long explanation."),
      user("add paging"),
      savedOn("Paging added.", modelHistory),
      user("thanks"),
      assistant("You're welcome."),
    ]);
    expect(history).toHaveLength(8);
    expect(history[3]?.content).toBe("Styled, with a long explanation.");
    expect(saved).toEqual({
      capsule,
      modelHistory,
      start: 4,
      replacedEntries: 2,
    });
    expect([...saved!.modelHistory, ...history.slice(saved!.start)]).toEqual([
      ...modelHistory,
      user("add paging"),
      assistant("Paging added."),
      user("thanks"),
      assistant("You're welcome."),
    ]);
  });

  it("uses the latest capsule, which holds the earlier ones", () => {
    const later = {
      ...capsule,
      note: "State: styled too.",
      modelHistory: [user("e"), assistant("f")],
      replacedEntries: 4,
    };
    const { saved } = restoreHistory([
      user("a"),
      assistant("b"),
      user("c"),
      savedOn("d", [], 2),
      user("e"),
      assistant("f"),
      user("g"),
      { ...assistant("h"), capsule: later },
    ]);
    expect(saved?.capsule.note).toBe("State: styled too.");
    expect(saved?.modelHistory).toEqual([user("e"), assistant("f")]);
    expect(saved?.start).toBe(6);
    expect(saved?.replacedEntries).toBe(4);
  });

  it("restores the chat whole when the saved snapshot is invalid", () => {
    expect(
      restoreHistory([
        user("a"),
        assistant("b"),
        user("c"),
        savedOn("d", [], 0),
      ]).saved
    ).toBeNull();
    expect(
      restoreHistory([
        user("a"),
        assistant("b"),
        {
          ...savedOn("d", []),
          capsule: {
            ...capsule,
            keptTurns: 1,
          } as unknown as SavedMessage["capsule"],
        },
      ]).saved
    ).toBeNull();
  });

  it("keeps model-only retry turns that the visible chat never saved", () => {
    const modelHistory = [
      user("read file"),
      assistant("I cannot."),
      user("retry with the filesystem tool"),
      assistant("The file says hello."),
    ];
    const { history, saved } = restoreHistory([
      user("older"),
      assistant("Done."),
      user("read file"),
      assistant("The file says hello."),
      user("what next?"),
      savedOn("Continue.", modelHistory),
    ]);
    expect([...saved!.modelHistory, ...history.slice(saved!.start)]).toEqual([
      ...modelHistory,
      user("what next?"),
      assistant("Continue."),
    ]);
  });

  it("finds the cut summariseOldest made in the chat as it was saved", async () => {
    const readBoth =
      call("read_text_file", { path: "C:/p/a" }) +
      call("read_text_file", { path: "C:/p/b" });
    // The model's history: one turn for the results of one reply's calls
    const live = [
      user("read a and b"),
      assistant(readBoth),
      user(
        results(result("read_text_file", "A"), result("read_text_file", "B"))
      ),
      assistant("Both are short."),
      user("compare them"),
      assistant("A is older than B."),
    ];
    const out = await summariseOldest(live, null, 60, async () => "note");
    expect(out?.history).toEqual(live.slice(4));

    // The chat: one message per result, the round-limit notice, and the
    // capsule saved on the reply to the request that needed it
    const { history, saved } = restoreHistory([
      user("read a and b"),
      assistant(readBoth),
      user(result("read_text_file", "A")),
      user(result("read_text_file", "B")),
      assistant("Both are short."),
      assistant("Stopped after 20 rounds of tool calls."),
      user("compare them"),
      assistant("A is older than B."),
      user("which is longer?"),
      {
        ...assistant("B."),
        capsule: {
          ...out!.capsule,
          modelHistory: out!.history,
          replacedEntries: live.length - out!.history.length,
        },
      },
    ]);
    expect(saved?.capsule).toEqual(out!.capsule);
    expect(history).toHaveLength(8);
    expect([...saved!.modelHistory, ...history.slice(saved!.start)]).toEqual([
      ...live.slice(4),
      user("which is longer?"),
      assistant("B."),
    ]);
  });
});

describe("keepCharsFor", () => {
  it("keeps what fits under CLEAR_TO beside the system prompt and capsule", () => {
    // Bonsai 2 27B: 24k window, a 10k-character system prompt
    const keep = keepCharsFor(24576, 10_000, 0.4);
    expect(keep).toBeCloseTo(24576 * 3 * 0.3 - 10_000);
    // Prompt, the largest capsule and the kept turns: 40% of the window
    expect((10_000 + 24576 * 3 * 0.1 + keep) / (24576 * 3)).toBeCloseTo(0.4);
  });

  it("keeps at most a quarter of a large window", () => {
    expect(keepCharsFor(131072, 10_000, 0.4)).toBe(131072 * 3 * 0.25);
  });

  it("always keeps a little, however small the window", () => {
    expect(keepCharsFor(8192, 20_000, 0.4)).toBeCloseTo(8192 * 3 * 0.1);
  });
});
