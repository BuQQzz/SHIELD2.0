import { describe, expect, it, vi } from "vitest";
import {
  addToCapsule,
  noteRequest,
  renderCapsule,
  summariseOldest,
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

describe("summariseOldest", () => {
  const history = [
    user("build a search page"),
    assistant("Built it."),
    user("now style it"),
    assistant("Styled."),
  ];

  it("asks for a note on the turns it removes and keeps the rest", async () => {
    const writeNote = vi.fn().mockResolvedValue("All done so far.");
    const out = await summariseOldest(history, null, 30, writeNote);

    expect(writeNote).toHaveBeenCalledWith(history.slice(0, 2));
    expect(out?.history).toEqual(history.slice(2));
    expect(out?.capsule.requests).toEqual(["build a search page"]);
    expect(out?.capsule.note).toBe("All done so far.");
  });

  it("keeps a long latest answer, shortened, instead of dropping it", async () => {
    // 8K window: a quarter is ~6,000 characters, the last answer was 7,937
    const answer = `## How it all comes together ${"z".repeat(7900)} In short: DNS, then TCP, then HTTP.`;
    const long = [...history, user("now tie them together"), assistant(answer)];
    const out = await summariseOldest(long, null, 6000, async () => "note");

    expect(out?.history).toHaveLength(2);
    expect(out?.history[0]!.content).toBe("now tie them together");
    const kept = out!.history[1]!.content;
    expect(kept.startsWith("## How it all comes together")).toBe(true);
    expect(kept.endsWith("then TCP, then HTTP.")).toBe(true);
    expect(kept.length).toBeLessThan(6000);
  });

  it("still makes room when the model cannot write a note", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = await summariseOldest(history, null, 30, () =>
      Promise.reject(new Error("HTTP 500"))
    );
    warn.mockRestore();

    expect(out?.history).toEqual(history.slice(2));
    expect(out?.capsule.note).toBe("");
  });

  it("passes Stop on", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    await expect(
      summariseOldest(history, null, 30, () => Promise.reject(abort))
    ).rejects.toBe(abort);
  });

  it("does nothing when there is nothing older to summarise", async () => {
    const writeNote = vi.fn();
    expect(await summariseOldest(history, null, 10_000, writeNote)).toBeNull();
    expect(writeNote).not.toHaveBeenCalled();
  });

  it("folds a slice of tool rounds into the lists without asking", async () => {
    const earlier = addToCapsule(null, [user("fix the wifi scripts")], "old");
    const writeNote = vi.fn();
    const rounds = [
      assistant(call("read_text_file", { path: "C:/p/run.ps1" })),
      user(results(result("read_text_file", "x"))),
      assistant(call("read_text_file", { path: "C:/p/set-radio.ps1" })),
      user(results(result("read_text_file", "y"))),
      assistant("Found it."),
    ];
    const out = await summariseOldest(rounds, earlier, 50, writeNote);

    expect(writeNote).not.toHaveBeenCalled();
    expect(out?.capsule.note).toBe("old");
    expect(out?.capsule.steps.map((s) => s.target)).toEqual([
      "C:/p/run.ps1",
      "C:/p/set-radio.ps1",
    ]);
  });
});

describe("the plan in the capsule", () => {
  const planCall = (plan: { step: string; status: string }[]) =>
    `<tool_call>\n<server>plan</server>\n<tool>update_plan</tool>\n<arguments>${JSON.stringify({ plan })}</arguments>\n</tool_call>`;

  it("keeps the last removed update_plan and shows it before the note", () => {
    const older: HistoryEntry[] = [
      { role: "user", content: "build kanban" },
      {
        role: "assistant",
        content: planCall([{ step: "models", status: "in_progress" }]),
      },
      { role: "user", content: "<tool_result>ok</tool_result>" },
      {
        role: "assistant",
        content: planCall([
          { step: "models", status: "completed" },
          { step: "server", status: "in_progress" },
          { step: "README", status: "pending" },
        ]),
      },
    ];
    const capsule = addToCapsule(null, older, "State: server next.");
    expect(capsule.plan).toEqual([
      { step: "models", status: "completed" },
      { step: "server", status: "in_progress" },
      { step: "README", status: "pending" },
    ]);
    const text = renderCapsule(capsule);
    expect(text).toContain("Your plan as you last updated it:");
    expect(text).toContain("- [done] models");
    expect(text).toContain("- [in progress] server");
    expect(text).toContain("- [not done] README");
    expect(text.indexOf("Your plan")).toBeLessThan(text.indexOf("Your note"));
  });

  it("keeps the earlier plan when the removed turns have none", () => {
    const first = addToCapsule(
      null,
      [
        {
          role: "assistant",
          content: planCall([{ step: "tests", status: "pending" }]),
        },
      ],
      "n"
    );
    const second = addToCapsule(
      first,
      [{ role: "assistant", content: "Reading the file." }],
      ""
    );
    expect(second.plan).toEqual([{ step: "tests", status: "pending" }]);
    expect(addToCapsule(null, [], "n").plan).toBeUndefined();
  });

  it("asks a long-task note for labelled lines", () => {
    expect(noteRequest("next", [], true)).toContain(
      "each starting with its label"
    );
    expect(noteRequest("next")).not.toContain("each starting with its label");
  });
});
