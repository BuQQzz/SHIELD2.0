import { describe, expect, it } from "vitest";
import {
  addToCapsule,
  renderCapsule,
  requestText,
  stepsFrom,
} from "./taskCapsule";
import { compactHistory, type HistoryEntry } from "./historyCompaction";

const call = (tool: string, args: Record<string, unknown>) =>
  `<tool_call>\n<server>filesystem</server>\n<tool>${tool}</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>`;

const result = (tool: string, body: string) =>
  `<tool_result trusted="false">\n<tool>${tool}</tool>\n<result>\n${body}\n</result>\n</tool_result>`;

const failure = (tool: string, error: string) =>
  `<tool_result trusted="false">\n<tool>${tool}</tool>\n<error>${error}</error>\n</tool_result>`;

const results = (...blocks: string[]) =>
  `You executed ${blocks.length} tool call(s). Here are the results:\n\n${blocks.join("\n\n")}\n\nIf you need another tool, call it now.`;

const user = (content: string): HistoryEntry => ({ role: "user", content });

const assistant = (content: string): HistoryEntry => ({
  role: "assistant",
  content,
});

const bigFile = "const x = 1;\n".repeat(400); // ~5k characters

describe("requestText", () => {
  it("drops the notes SHIELD appends for the model", () => {
    expect(
      requestText(
        "add dark mode\n\n[Current folder: C:/p]\n\n[Not run: your last tool call(s) were stopped: write_file C:/p/a.js. Make them again.]"
      )
    ).toBe("add dark mode");
  });

  it("drops the work record too, brackets in commands and all", () => {
    expect(
      requestText(
        "run the tests\n\n[Current folder: C:/p]\n\n[SHIELD's record of the changes and commands in this conversation, from the tools' actual results:\n- ran `[Console]::Write(1)` - exit 0\n- edited a.ps1]"
      )
    ).toBe("run the tests");
  });

  it("unwraps the tool retry prompt", () => {
    expect(
      requestText(
        "You have MCP filesystem tools available in this environment.\nAllowed tools: write_file.\nNo prose before or after the tool call.\n\nUser request: make a notes.txt"
      )
    ).toBe("make a notes.txt");
  });

  it("keeps a request on one line, cut only past its limit", () => {
    const long = `build ${"a very long request ".repeat(40)}`;
    expect(requestText(long)).toBe(long.trim());
    const text = requestText(long, 300);
    expect(text.length).toBe(300);
    expect(text.endsWith("…")).toBe(true);
    expect(requestText("a\nb")).toBe("a b");
  });
});

describe("the latest request in a capsule", () => {
  it("is shown whole, older ones short", () => {
    const task = `Make a shopping list. ${"Look up prices. ".repeat(30)}Write it to Shopping_List.md, then add one line to the checklist.`;
    const capsule = addToCapsule(
      null,
      [
        { role: "user", content: `First: ${"old request ".repeat(40)}` },
        { role: "assistant", content: "ok" },
        { role: "user", content: task },
      ],
      ""
    );
    const text = renderCapsule(capsule);
    expect(text).toContain(
      "Write it to Shopping_List.md, then add one line to the checklist."
    );
    expect(text).toMatch(/1\. "First: [^"]{0,300}…"/);
  });
});

describe("stepsFrom", () => {
  it("lists what each call did, counting repeats", () => {
    const steps = stepsFrom([
      user("build it"),
      assistant(call("write_file", { path: "C:/p/index.html", content: "x" })),
      user(results(result("write_file", "Successfully wrote"))),
      assistant(call("edit_file", { path: "C:/p/app.js", edits: [] })),
      user(results(result("edit_file", "@@ -1 +1 @@"))),
      assistant(call("edit_file", { path: "C:/p/app.js", edits: [] })),
      user(results(result("edit_file", "@@ -2 +2 @@"))),
      assistant("Done."),
    ]);
    expect(steps).toEqual([
      { verb: "wrote", target: "C:/p/index.html", count: 1 },
      { verb: "edited", target: "C:/p/app.js", count: 2 },
    ]);
  });

  it("marks failed calls and calls a mode refused", () => {
    const steps = stepsFrom([
      assistant(
        call("edit_file", { path: "C:/p/a.js", edits: [] }) +
          call("write_file", { path: "C:/p/b.js", content: "x" })
      ),
      user(
        results(
          failure("edit_file", "Could not find exact match for edit"),
          failure(
            "write_file",
            "Plan mode: 'write_file' was NOT executed and has been recorded"
          )
        )
      ),
    ]);
    expect(steps.map((s) => s.outcome)).toEqual(["failed", "not run"]);
  });

  it("names web searches, pages, moves and multi-file reads", () => {
    const steps = stepsFrom([
      assistant(
        call("web_search", { query: "node lts" }) +
          call("fetch_page", { url: "https://nodejs.org/en" }) +
          call("move_file", { source: "C:/p/a", destination: "C:/p/b" }) +
          call("read_multiple_files", { paths: ["C:/p/x", "C:/p/y"] })
      ),
    ]);
    expect(steps.map((s) => `${s.verb} ${s.target}`)).toEqual([
      'searched the web for "node lts"',
      "read the page https://nodejs.org/en",
      "moved C:/p/a → C:/p/b",
      "read C:/p/x, C:/p/y",
    ]);
  });

  it("still finds the paths after old payloads were cleared", () => {
    const history = [
      assistant(call("write_file", { path: "C:/p/big.js", content: bigFile })),
      user(results(result("write_file", "Successfully wrote"))),
      assistant("ok"),
    ];
    const cleared = compactHistory(history, 1).history;
    expect(cleared[0]!.content).not.toContain("const x");
    expect(stepsFrom(cleared)).toEqual([
      { verb: "wrote", target: "C:/p/big.js", count: 1 },
    ]);
  });

  it("does not guess outcomes when results and calls do not line up", () => {
    const steps = stepsFrom([
      assistant(
        call("read_text_file", { path: "C:/p/a" }) +
          call("read_text_file", { path: "C:/p/b" })
      ),
      user(results(failure("read_text_file", "ENOENT"))),
    ]);
    expect(steps.every((s) => s.outcome === undefined)).toBe(true);
  });
});

describe("addToCapsule", () => {
  const older = [
    user("build a search page\n\n[Current folder: C:/p]"),
    assistant(call("write_file", { path: "C:/p/index.html", content: "x" })),
    user(results(result("write_file", "Successfully wrote"))),
    assistant("Built it."),
  ];

  it("keeps what the user typed, not the tool results", () => {
    const capsule = addToCapsule(null, older, "Page done; styling left.");
    expect(capsule.requests).toEqual(["build a search page"]);
    expect(capsule.steps).toHaveLength(1);
    expect(capsule.note).toBe("Page done; styling left.");
  });

  it("adds to an earlier capsule and replaces its note", () => {
    const first = addToCapsule(null, older, "first note");
    const second = addToCapsule(
      first,
      [
        user("now style it"),
        assistant(
          call("write_file", { path: "C:/p/index.html", content: "y" })
        ),
        user(results(result("write_file", "Successfully wrote"))),
        assistant("Styled."),
      ],
      "second note"
    );
    expect(second.requests).toEqual(["build a search page", "now style it"]);
    expect(second.steps).toEqual([
      { verb: "wrote", target: "C:/p/index.html", count: 2 },
    ]);
    expect(second.note).toBe("second note");
    // The first capsule is not changed by the second
    expect(first.steps[0]!.count).toBe(1);
  });

  it("keeps the old note when the model wrote none", () => {
    const first = addToCapsule(null, older, "first note");
    expect(addToCapsule(first, [user("more")], "").note).toBe("first note");
  });

  it("drops tool calls from the note", () => {
    const capsule = addToCapsule(
      null,
      older,
      `Next: style it.\n${call("read_text_file", { path: "C:/p/a" })}`
    );
    expect(capsule.note).toBe("Next: style it.");
  });

  it("keeps the latest 12 requests and counts the rest", () => {
    const many = Array.from({ length: 15 }, (_, i) => [
      user(`request ${i}`),
      assistant(`answer ${i}`),
    ]).flat();
    const capsule = addToCapsule(null, many, "");
    expect(capsule.requests).toHaveLength(12);
    expect(capsule.requests[0]).toBe("request 3");
    expect(capsule.earlierRequests).toBe(3);
  });
});
