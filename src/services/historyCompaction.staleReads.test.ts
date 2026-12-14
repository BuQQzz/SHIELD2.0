import { describe, expect, it } from "vitest";
import { compactHistory, compactStaleReads } from "./historyCompaction";

const readResult = (body: string) =>
  `You executed 1 tool call(s). Here are the results:\n\n<tool_result trusted="false">\n<tool>read_text_file</tool>\n<result>\n${body}\n</result>\n</tool_result>`;

describe("cleared reads of code", () => {
  it("keep the definitions they showed", () => {
    const py = [
      "import json",
      "def load_data(path: Path) -> dict:",
      "    return json.loads(path.read_text())",
      "class Budget:",
      "    def check(self, amount):",
      "        pass",
      "async function fetchRates() {",
      "export const total = (items) => items.length;",
      ...Array(200).fill("    x = 1"),
    ].join("\n");
    const history = [
      { role: "user" as const, content: "build it" },
      { role: "assistant" as const, content: "Reading." },
      { role: "user" as const, content: readResult(py) },
      { role: "assistant" as const, content: "Done." },
    ];
    const out = compactHistory(history, 1).history[2]!.content;
    expect(out).toContain("It showed these definitions");
    expect(out).toContain("def load_data(path: Path) -> dict\n");
    expect(out).toContain("class Budget\n");
    expect(out).toContain("def check(self, amount)");
    expect(out).toContain("async function fetchRates()");
    expect(out).toContain("export const total = (items) => items.length;");
    expect(out).not.toContain("x = 1");
    expect(out).not.toContain("import json");
  });

  // g33: a note with many definitions passed the 400-character mark and
  // was cleared again at every later clearing, changing early results by a
  // few characters each time and costing the server a re-read (2026-11-12)
  it("are left alone once cleared, also by stale-read clearing", () => {
    const py = Array.from(
      { length: 40 },
      (_, i) => `def step_${i}(rows):\n    return rows`
    ).join("\n");
    const readCall = `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"/p/spend.py"}</arguments>\n</tool_call>`;
    const history = [
      { role: "user" as const, content: "build it" },
      { role: "assistant" as const, content: readCall },
      { role: "user" as const, content: readResult(py) },
      { role: "assistant" as const, content: "Done." },
    ];
    const once = compactHistory(history, 1).history;
    expect(once[2]!.content.length).toBeGreaterThan(400);
    const twice = compactHistory(once, 1);
    expect(twice.savedChars).toBe(0);
    expect(twice.history[2]).toBe(once[2]);
    // read again later: the cleared copy is not rewritten as an older read
    const later = [
      ...once,
      { role: "assistant" as const, content: readCall },
      { role: "user" as const, content: readResult(py) },
      { role: "assistant" as const, content: "Done." },
    ];
    const stale = compactStaleReads(later);
    expect(stale.history[2]).toBe(later[2]);
  });

  it("say nothing extra for text that is not code", () => {
    const history = [
      { role: "user" as const, content: "build it" },
      { role: "assistant" as const, content: "Reading." },
      {
        role: "user" as const,
        content: readResult("some notes\n".repeat(100)),
      },
      { role: "assistant" as const, content: "Done." },
    ];
    expect(compactHistory(history, 1).history[2]!.content).not.toContain(
      "definitions"
    );
  });
});

describe("compactStaleReads", () => {
  const readCall = (args: Record<string, unknown>) =>
    `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>`;
  const v1 = "def old_version():\n" + "    pass\n".repeat(100);
  const v2 = "def new_version():\n" + "    pass\n".repeat(100);

  it("clears a read the model has since read again, and only that", () => {
    const history = [
      { role: "user" as const, content: "build it" },
      {
        role: "assistant" as const,
        content: readCall({ path: "/p/spend.py" }),
      },
      { role: "user" as const, content: readResult(v1) },
      {
        role: "assistant" as const,
        content: readCall({ path: "/p/other.py" }),
      },
      { role: "user" as const, content: readResult(v1) },
      {
        role: "assistant" as const,
        content: readCall({ path: "/p/spend.py" }),
      },
      { role: "user" as const, content: readResult(v2) },
      { role: "assistant" as const, content: "Done." },
    ];
    const { history: out, savedChars } = compactStaleReads(history);
    expect(savedChars).toBeGreaterThan(500);
    expect(out[2]!.content).toContain(
      "an older read of spend.py. You read those lines again later"
    );
    expect(out[2]!.content).not.toContain("old_version");
    // other.py was read once; the latest spend.py read stays
    expect(out[4]).toBe(history[4]);
    expect(out[6]).toBe(history[6]);
  });

  it("keeps a part of a file that the later read did not show", () => {
    const history = [
      { role: "user" as const, content: "build it" },
      {
        role: "assistant" as const,
        content: readCall({ path: "/p/spend.py", tail: 100 }),
      },
      { role: "user" as const, content: readResult(v1) },
      {
        role: "assistant" as const,
        content: readCall({ path: "/p/spend.py", head: 40 }),
      },
      { role: "user" as const, content: readResult(v2) },
      { role: "assistant" as const, content: "Done." },
    ];
    expect(compactStaleReads(history).savedChars).toBe(0);
    // a later tail at least as long covers a tail (g5: 370, 372, 374)
    history[3] = {
      role: "assistant",
      content: readCall({ path: "/p/spend.py", tail: 120 }),
    };
    expect(compactStaleReads(history).savedChars).toBeGreaterThan(500);
    history[3] = {
      role: "assistant",
      content: readCall({ path: "/p/spend.py", tail: 50 }),
    };
    expect(compactStaleReads(history).savedChars).toBe(0);
    // ... and a whole-file read covers it
    history[3] = {
      role: "assistant",
      content: readCall({ path: "/p/spend.py" }),
    };
    expect(compactStaleReads(history).savedChars).toBeGreaterThan(500);
  });

  const cmd = (command: string) =>
    `<tool_call>\n<server>terminal</server>\n<tool>run_command</tool>\n<arguments>${JSON.stringify({ command, reason: "look" })}</arguments>\n</tool_call>`;
  const out = (body: string) =>
    `You executed 1 tool call(s). Here are the results:\n\n<tool_result trusted="false">\n<tool>run_command</tool>\n<result>\n${body}\n</result>\n</tool_result>`;
  const session = (first: string, second: string) => [
    { role: "user" as const, content: "add it" },
    { role: "assistant" as const, content: cmd(first) },
    { role: "user" as const, content: out(v1) },
    { role: "assistant" as const, content: cmd(second) },
    { role: "user" as const, content: out(v2) },
    { role: "assistant" as const, content: "Done." },
  ];
  const cleared = (first: string, second: string) =>
    compactStaleReads(session(first, second)).savedChars > 0;

  it("counts sed, awk and cat reads in commands (g8-g10)", () => {
    const at = "cd /p/project && ";
    // g10: 640-760, then 700-835 does not cover 640-699
    expect(
      cleared(
        `${at}sed -n '640,760p' spend.py`,
        `${at}sed -n '700,835p' spend.py`
      )
    ).toBe(false);
    expect(
      cleared(
        `${at}sed -n '700,760p' spend.py`,
        `${at}sed -n '640,835p' spend.py`
      )
    ).toBe(true);
    // several ranges, covered by several later ones together
    expect(
      cleared(
        `sed -n '397,458p;567,634p' spend.py`,
        `sed -n '390,460p;560,640p' spend.py`
      )
    ).toBe(true);
    // g10: the same awk span twice
    expect(
      cleared(
        "awk '/^def cmd_list/,/^def cmd_summary/' spend.py",
        "awk '/^def cmd_list/,/^def cmd_summary/' spend.py"
      )
    ).toBe(true);
    // a whole read covers any part, by full path or by name
    expect(
      cleared(`${at}sed -n '458,526p' spend.py`, "cat /p/project/spend.py")
    ).toBe(true);
    expect(
      cleared(
        `${at}echo "=== status ===" && sed -n '1,9p' spend.py`,
        `${at}cat spend.py`
      )
    ).toBe(true);
  });

  it("keeps a command that did more than show the file", () => {
    expect(
      cleared(
        "python3 -m py_compile spend.py && sed -n '1,9p' spend.py",
        "cat spend.py"
      )
    ).toBe(false);
    expect(
      cleared("sed -n '490,516p' spend.py | cat -A | head -30", "cat spend.py")
    ).toBe(false);
    expect(cleared("grep -n def spend.py", "cat spend.py")).toBe(false);
    expect(cleared("sed -n '1,9p' spend.py", "cat other.py")).toBe(false);
    expect(cleared("sed -i '1,9d' spend.py", "cat spend.py")).toBe(false);
  });

  it("never touches the results the model is about to see", () => {
    const history = [
      { role: "user" as const, content: "build it" },
      {
        role: "assistant" as const,
        content: readCall({ path: "/p/spend.py" }),
      },
      { role: "user" as const, content: readResult(v1) },
    ];
    expect(compactStaleReads(history).savedChars).toBe(0);
  });
});
