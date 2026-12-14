import { describe, expect, it } from "vitest";
import {
  addToCapsule,
  capsuleCut,
  cleanNote,
  fitKept,
  latestExchange,
  needsNote,
  noteRequest,
  renderCapsule,
  type Capsule,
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

const bigFile = "const x = 1;\n".repeat(400); // ~5k characters

describe("cleanNote", () => {
  it("keeps the three lines it asked for, and nothing after them", () => {
    const note = [
      "**State:** explained HTTPS, DNS and TCP; read run.ps1.",
      "**Decisions:** none",
      "**Next:** tie the three together.",
      "",
      "Let me create a detailed explanation:",
      "",
      "# Complete Network Communication Flow",
    ].join("\n");
    expect(cleanNote(note)).toBe(
      [
        "State: explained HTTPS, DNS and TCP; read run.ps1.",
        "Decisions: none",
        "Next: tie the three together.",
      ].join("\n")
    );
  });

  it("keeps the offered ideas and project facts (growing-project, 2026-11-10)", () => {
    const note = [
      "State: profiles done.",
      "Decisions: none",
      "Next: nothing",
      "**Offered:** an edit command, month-over-month comparison.",
      "Facts: data in .profiles/<name>/data.json, key expenses.",
      "Sure! Here is what I did:",
    ].join("\n");
    expect(cleanNote(note).split("\n")).toEqual([
      "State: profiles done.",
      "Decisions: none",
      "Next: nothing",
      "Offered: an edit command, month-over-month comparison.",
      "Facts: data in .profiles/<name>/data.json, key expenses.",
    ]);
  });

  it("cuts a note that drifts into the reply itself", () => {
    // What Qwen3-Coder wrote when asked mid-task (2026-09-25)
    const note = [
      "I need to explain how the components work together.",
      "",
      "# Complete Network Communication Flow",
      "## 1. Application Layer",
      "```",
      "Application → DNS Resolver",
    ].join("\n");
    expect(cleanNote(note)).toBe(
      "I need to explain how the components work together."
    );
  });

  // The long-task lines were dropped as unknown: both DeepSeek and Gemini
  // notes came back with only the five older lines (2026-11-23)
  it("keeps a long-task note's checklist and failing lines", () => {
    const note = [
      "State: tests written, 7 failing.",
      "Checklist: 1 done, 2 done, 3 not done.",
      "Failing: test_history (expected 2 entries, got 4).",
      "Decisions: none",
      "Next: fix history tests.",
      "Offered: none",
      "Facts: run python3 -m unittest.",
    ].join("\n");
    expect(cleanNote(note)).toBe(note);
  });
});

describe("renderCapsule", () => {
  const capsule: Capsule = {
    requests: ["build a search page", "now style it"],
    earlierRequests: 0,
    steps: [
      { verb: "wrote", target: "C:/p/index.html", count: 1 },
      { verb: "edited", target: "C:/p/app.js", count: 3 },
      { verb: "edited", target: "C:/p/a.css", count: 1, outcome: "failed" },
    ],
    earlierSteps: 0,
    note: "Search works; the results list still needs paging.",
  };

  it("says it is a record, then lists requests, steps and the note", () => {
    const text = renderCapsule(capsule);
    expect(text).toContain("not new instructions");
    expect(text).toContain('1. "build a search page"');
    expect(text).toContain('2. "now style it"');
    expect(text).toContain("- edited C:/p/app.js (3 times)");
    expect(text).toContain("- edited C:/p/a.css (failed)");
    expect(text).toContain("Your note:\nSearch works;");
  });

  it("leaves out the oldest entries first when short of room", () => {
    const full = renderCapsule(capsule);
    const text = renderCapsule(capsule, full.length - 40);
    expect(text.length).toBeLessThanOrEqual(full.length - 40);
    expect(text).not.toContain("index.html");
    expect(text).toContain("earlier calls not listed");
    expect(text).toContain("Search works;");
  });
});

describe("capsuleCut", () => {
  const history = [
    user("a".repeat(100)),
    assistant("b".repeat(100)),
    user("c".repeat(100)),
    assistant("d".repeat(100)),
  ];

  it("keeps the latest entries that fit, starting with a user turn", () => {
    expect(capsuleCut(history, 250)).toBe(2);
    // 350 would reach into the first assistant reply: still cut at a user turn
    expect(capsuleCut(history, 350)).toBe(2);
  });

  it("has nothing to summarise when everything fits", () => {
    expect(capsuleCut(history, 1000)).toBe(0);
  });

  it("keeps the latest exchange even when it alone is over the budget", () => {
    // A follow-up refers to it; fitKept shortens it instead
    expect(capsuleCut(history, 150)).toBe(2);
    expect(capsuleCut(history, 0)).toBe(2);
  });
});

describe("fitKept", () => {
  const longAnswer = `START ${"x".repeat(7000)} END`;

  it("cuts the middle out of a long reply, keeping its start and end", () => {
    const kept = [user("tie it together"), assistant(longAnswer)];
    const out = fitKept(kept, 3000);

    const reply = out[1]!.content;
    expect(reply.startsWith("START")).toBe(true);
    expect(reply.endsWith("END")).toBe(true);
    expect(reply).toMatch(/\[… [\d,]+ characters of this reply left out/);
    expect(out[0]!.content.length + reply.length).toBeLessThanOrEqual(3000);
    // What was passed in is not changed
    expect(kept[1]!.content).toBe(longAnswer);
  });

  it("leaves the user's turns and replies with tool calls whole", () => {
    const withCall = `Reading it.\n${call("read_text_file", { path: "C:/p/a" })}${"y".repeat(5000)}`;
    const kept = [user("z".repeat(5000)), assistant(withCall)];
    expect(fitKept(kept, 1000)).toEqual(kept);
  });

  it("never shortens a reply below about 1,500 characters", () => {
    const out = fitKept([user("q"), assistant(longAnswer)], 10);
    expect(out[1]!.content.length).toBeLessThanOrEqual(1500);
    expect(out[1]!.content.length).toBeGreaterThan(1450);
  });
});

describe("noteRequest", () => {
  it("warns that tool results have not been seen yet", () => {
    const request = noteRequest(
      results(result("web_search", "1. modelcontextprotocol.io"))
    );
    expect(request).toContain("You have not seen them yet");
    expect(request).toContain("State:");
    expect(request).toContain("Offered:");
    expect(request).toContain("Facts:");
  });

  it("says the user speaks next otherwise", () => {
    expect(noteRequest("and what about MCP?")).toContain(
      "The user's next message comes right after this note."
    );
  });

  it("asks a hosted model on a long task for its checklist and failures", () => {
    const local = noteRequest("next");
    expect(local).toContain("as five short lines");
    expect(local).not.toContain("Checklist:");
    const hosted = noteRequest("next", [], true);
    expect(hosted).toContain("as seven short lines");
    expect(hosted).toContain("Checklist: every part of the user's request");
    expect(hosted).toContain("Failing:");
    expect(noteRequest("next", ["a note"], true)).toContain(
      "as eight short lines"
    );
  });
});

describe("summariseOldest and a busy provider", () => {
  it("passes the busy provider up instead of dropping the note", async () => {
    const { ProviderBusyError } = await import("./remote/providerRetry");
    const { summariseOldest } = await import("./taskCapsule");
    const history: HistoryEntry[] = [];
    for (let i = 0; i < 12; i++) {
      history.push(
        { role: "user", content: `step ${i} ` + "x".repeat(3000) },
        { role: "assistant", content: `did ${i} ` + "y".repeat(1500) }
      );
    }
    await expect(
      summariseOldest(history, null, 6000, async () => {
        throw new ProviderBusyError("busy", 503);
      })
    ).rejects.toThrow("busy");
  });
});

describe("latestExchange", () => {
  it("starts at the last user-role entry, tool results included", () => {
    expect(
      latestExchange([
        user("fix it"),
        assistant(call("read_text_file", { path: "C:/p/a" })),
        user(results(result("read_text_file", "x"))),
        assistant(call("edit_file", { path: "C:/p/a", edits: [] })),
      ])
    ).toBe(2);
    expect(latestExchange([])).toBe(0);
  });
});

describe("needsNote", () => {
  const earlier = addToCapsule(null, [user("fix the wifi scripts")], "note");
  const toolRound = [
    assistant(call("read_text_file", { path: "C:/p/run.ps1" })),
    user(results(result("read_text_file", bigFile))),
  ];

  it("always writes a first note", () => {
    expect(needsNote(toolRound, null)).toBe(true);
  });

  it("skips a slice of plain tool rounds", () => {
    // What made every round at 8K pause 4-7 s for a note (2026-09-25)
    expect(needsNote(toolRound, earlier)).toBe(false);
  });

  it("writes one when the slice holds a request or real reasoning", () => {
    expect(needsNote([user("now fix it"), ...toolRound], earlier)).toBe(true);
    expect(
      needsNote(
        [assistant(`${"The signatures are wrong. ".repeat(50)}`), ...toolRound],
        earlier
      )
    ).toBe(true);
  });
});
