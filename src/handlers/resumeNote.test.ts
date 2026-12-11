import { describe, expect, it } from "vitest";
import type { Message } from "../types/conversation";
import type { Plan } from "../config/plan";
import { isCarryOn, resumeNote, turnEnd } from "./resumeNote";

let n = 0;
const msg = (
  role: Message["role"],
  content: string,
  extra: Partial<Message> = {}
): Message => ({
  id: `m${n++}`,
  role,
  content,
  timestamp: new Date(0),
  ...extra,
});

const result = (tool: string) =>
  msg("user", `<tool_result><tool>${tool}</tool></tool_result>`, {
    toolResult: { tool, serverName: "filesystem", success: true },
  });

const CALL =
  '<tool_call>\n<server>filesystem</server>\n<tool>write_file</tool>\n<arguments>{"path":"D:/p/a.md","content":"x"}</arguments>\n</tool_call>';

const plan: Plan = {
  steps: [
    { step: "Create folder structure", status: "completed" },
    { step: "Write charter", status: "in_progress" },
    { step: "Write claims ledger", status: "pending" },
  ],
  updatedAt: "2026-11-16T00:00:00.000Z",
  by: "model",
};

describe("isCarryOn", () => {
  it.each([
    "continue",
    "Continue.",
    "conninue",
    "lets contiinue",
    "let's continue",
    "ok continue please",
    "keep going",
    "go ahead",
    "carry on",
    "ok, go on",
    "proceed",
    "resume",
    "pick up where you left off",
    "continue with the plan",
    "continue from where you stopped",
    "next step",
    "finish it",
  ])("takes %s as a request to carry on", (text) =>
    expect(isCarryOn(text)).toBe(true)
  );

  it.each([
    "",
    "continue but use tabs instead of spaces",
    "why did you stop?",
    "can you continue the story in chapter 2 with a new character",
    "container",
    "what is the next step?",
    "finish the README and add a license section",
  ])("does not take %s as one", (text) => expect(isCarryOn(text)).toBe(false));
});

describe("turnEnd", () => {
  it("is finished after a plain answer, and in an empty chat", () => {
    expect(turnEnd([])).toEqual({ kind: "finished" });
    expect(turnEnd([msg("user", "hi"), msg("assistant", "Done.")])).toEqual({
      kind: "finished",
    });
  });

  it("sees a reply that came back empty", () => {
    const chat = [
      msg("user", "go"),
      result("write_file"),
      msg("assistant", "\n\n"),
    ];
    expect(turnEnd(chat)).toEqual({ kind: "empty" });
  });

  it("sees results that never got a reply", () => {
    const chat = [
      msg("user", "go"),
      msg("assistant", CALL),
      result("write_file"),
    ];
    expect(turnEnd(chat)).toEqual({ kind: "results" });
  });

  it("sees a message that never got a reply, but not the one being sent", () => {
    const chat = [msg("user", "build it")];
    expect(turnEnd(chat, "continue")).toEqual({ kind: "unanswered" });
    expect(turnEnd([...chat, msg("user", "continue")], "continue")).toEqual({
      kind: "unanswered",
    });
    expect(
      turnEnd([msg("assistant", "Done."), msg("user", "continue")], "continue")
    ).toEqual({ kind: "finished" });
  });

  it("names the calls of a last reply that never ran", () => {
    expect(turnEnd([msg("user", "go"), msg("assistant", CALL)])).toEqual({
      kind: "unrun",
      calls: ["write_file D:/p/a.md"],
    });
  });

  it("sees a pause and a reply cut off", () => {
    expect(
      turnEnd([msg("assistant", "Paused after 10 rounds", { resumable: true })])
    ).toEqual({ kind: "paused" });
    expect(
      turnEnd([msg("assistant", "The first part is", { truncated: true })])
    ).toEqual({ kind: "cutoff" });
  });
});

describe("resumeNote", () => {
  const emptyEnd = [
    msg("user", "go"),
    result("update_plan"),
    msg("assistant", ""),
  ];

  it("tells a carry-on how the turn ended and the plan's next open step", () => {
    const note = resumeNote(emptyEnd, "lets contiinue", plan);
    expect(note).toContain("carry on with the task");
    expect(note).toContain("came back empty");
    expect(note).toContain('next open step is "Write charter"');
    expect(note).toContain("Do not start over");
  });

  it("takes the first pending step when none is in progress", () => {
    const pending: Plan = {
      ...plan,
      steps: plan.steps.map((s) =>
        s.status === "in_progress" ? { ...s, status: "completed" } : s
      ),
    };
    expect(resumeNote(emptyEnd, "continue", pending)).toContain(
      '"Write claims ledger"'
    );
  });

  it("names calls that never ran", () => {
    const note = resumeNote(
      [msg("user", "go"), msg("assistant", CALL)],
      "continue"
    );
    expect(note).toContain("never ran");
    expect(note).toContain("write_file D:/p/a.md");
  });

  it("points a carry-on after a finished turn at the open plan step", () => {
    const done = [msg("user", "go"), msg("assistant", "Step one is done.")];
    expect(resumeNote(done, "continue", plan)).toContain('"Write charter"');
    expect(resumeNote(done, "continue")).toBe("");
  });

  it("only says how the turn ended when the user asks something else", () => {
    const note = resumeNote(emptyEnd, "why did you stop?", plan);
    expect(note).toContain("came back empty");
    expect(note).not.toContain("carry on");
    expect(note).not.toContain("Write charter");
  });

  it("adds nothing to an ordinary message after a finished turn or a pause", () => {
    const done = [msg("user", "go"), msg("assistant", "Done.")];
    expect(resumeNote(done, "now add tests", plan)).toBe("");
    const paused = [msg("assistant", "Paused", { resumable: true })];
    expect(resumeNote(paused, "try another way", plan)).toBe("");
    expect(resumeNote(paused, "continue", plan)).toContain("paused");
  });
});
