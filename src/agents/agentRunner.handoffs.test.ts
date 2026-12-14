import { describe, expect, it, vi } from "vitest";
import { SKIPPED_BY_USER } from "../services/llamaServer/rescue";
import {
  changedChecks,
  namedFilesNote,
  runAgent,
  type AgentRunDeps,
} from "./agentRunner";
import { TeamRun } from "./team";
import type { MCPToolResult } from "../types/electron";

const call = (
  tool: string,
  args: Record<string, unknown>,
  server = "filesystem"
) =>
  `<tool_call>\n<server>${server}</server>\n<tool>${tool}</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>`;

const ok = (text: string): MCPToolResult => ({
  success: true,
  data: { content: [{ type: "text", text }] },
});

const HANDOFF_DONE =
  "HANDOFF\nSTATUS: DONE\nDONE: changed add.sh\nNEXT: nothing\nNOTES: none";

/** A fake model that answers with the next scripted reply, and a fake tool layer */
function harness(
  replies: string[],
  options: {
    used?: (turn: number) => number;
    size?: number;
    execute?: AgentRunDeps["execute"];
    isStopped?: () => boolean;
    isSkipped?: () => boolean;
    openSession?: AgentRunDeps["openSession"];
  } = {}
) {
  const sent: string[] = [];
  const thinking: (boolean | undefined)[] = [];
  const executed: string[] = [];
  let turn = 0;
  const deps: AgentRunDeps = {
    openSession: options.openSession ?? (async () => "s1"),
    chat: async (_id, message, chatOptions) => {
      sent.push(message);
      thinking.push(chatOptions?.thinking);
      const reply = replies[Math.min(turn, replies.length - 1)] ?? "";
      turn += 1;
      return reply;
    },
    contextOf: async () => ({
      used: options.used?.(turn) ?? 1000,
      size: options.size ?? 32768,
    }),
    closeSession: vi.fn(async () => {}),
    execute:
      options.execute ??
      (async (c) => {
        executed.push(`${c.tool} ${JSON.stringify(c.arguments)}`);
        return ok(
          c.tool === "run_command" ? "Exit code 0 · 0.1 s\nPASS" : "done"
        );
      }),
    buildPrompt: (spec) => `PROMPT for ${spec.role}`,
    isStopped: options.isStopped,
    isSkipped: options.isSkipped,
  };
  return { deps, sent, thinking, executed };
}

describe("runAgent", () => {
  it("ends the run PARTIAL, saying so, when the user skips the step", async () => {
    let skipped = false;
    const { deps, sent } = harness(
      [
        call("read_text_file", { path: "/p/a.js" }),
        call("read_text_file", { path: "/p/b.js" }),
      ],
      {
        isSkipped: () => skipped,
        execute: async () => {
          skipped = true;
          return ok("done");
        },
      }
    );
    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );
    expect(report.status).toBe("PARTIAL");
    expect(report.reason).toBe(SKIPPED_BY_USER);
    expect(report.skipped).toBe(true);
    // No report asked for: the user wants to move on
    expect(sent).toHaveLength(1);
  });

  it("seeds a fresh agent with the earlier hand-off and the team notes, not the old chat", async () => {
    const team = new TeamRun();
    team.addNote("run tests with ./test.sh");
    const earlier = {
      id: "h1",
      role: "coder" as const,
      task: "old task",
      status: "PARTIAL" as const,
      parsed: {
        found: true,
        status: "PARTIAL" as const,
        done: "add.sh",
        inProgress: "",
        next: "write sub.sh",
        notes: "",
      },
      work: {
        files: [{ path: "p/add.sh", action: "written" as const, ok: true }],
        commands: [],
        refused: [],
      },
    };
    team.saveHandoff(earlier);
    const { deps, sent } = harness([HANDOFF_DONE]);

    await runAgent(
      { role: "coder", task: "finish the job", team, continueFrom: earlier },
      deps
    );

    expect(sent[0]).toContain("TASK:\nfinish the job");
    expect(sent[0]).toContain("previous coder stopped with status PARTIAL");
    expect(sent[0]).toContain("NEXT: write sub.sh");
    expect(sent[0]).toContain("- files: p/add.sh written");
    expect(sent[0]).toContain("- run tests with ./test.sh");
    expect(sent[0]).not.toContain("old task");
  });

  it("lets agents leave team notes without touching the tools", async () => {
    const team = new TeamRun();
    const { deps, executed } = harness([
      call("add_team_note", { text: "the repo uses bash 5" }, "agents"),
      HANDOFF_DONE,
    ]);
    await runAgent({ role: "coder", task: "t", team }, deps);
    expect(executed).toEqual([]);
    expect(team.getNotes()).toEqual(["the repo uses bash 5"]);
  });

  it("numbers hand-offs per team", async () => {
    const team = new TeamRun();
    const a = await runAgent(
      { role: "coder", task: "a", team },
      harness([HANDOFF_DONE]).deps
    );
    const b = await runAgent(
      { role: "tester", task: "b", team },
      harness([HANDOFF_DONE]).deps
    );
    expect([a.handoffId, b.handoffId]).toEqual(["h1", "h2"]);
  });
});

describe("namedFilesNote", () => {
  it("gives each file the task names its full path in the project folder", () => {
    expect(
      namedFilesNote(
        "Read calc.py and test_calc.py. Add an assert to test_calc.py, then run python3 test_calc.py.",
        "/home/me/project/"
      )
    ).toBe(
      "[Files named in the task, in the project folder: /home/me/project/calc.py; /home/me/project/test_calc.py]"
    );
    expect(namedFilesNote("Fix src/app.js and README.md.", "C:\\work")).toBe(
      "[Files named in the task, in the project folder: C:\\work\\src\\app.js; C:\\work\\README.md]"
    );
  });

  it("leaves out full paths, abbreviations, numbers and a task with no folder", () => {
    const folder = "/home/me/project";
    expect(
      namedFilesNote(
        "Read /home/me/project/calc.py, e.g. its add (i.e. a + b), version 3.14, add(2, 3).",
        folder
      )
    ).toBe("");
    expect(namedFilesNote("Read calc.py", undefined)).toBe("");
  });

  it("is sent to the agent with its task", async () => {
    const { deps, sent } = harness(["HANDOFF\nSTATUS: DONE\nDONE: read it"]);
    await runAgent(
      { role: "reviewer", task: "Read calc.py", team: new TeamRun() },
      { ...deps, workspaceFolder: "/p" }
    );
    expect(sent[0]).toContain(
      "TASK:\nRead calc.py\n\n[Files named in the task, in the project folder: /p/calc.py]"
    );
  });
});

// Live (2026-10-26): a coder made a failing test pass by rewriting its three
// old asserts to the new, wrong values
describe("changedChecks", () => {
  const old =
    "assert add(2, 3) == 5\nassert add(0, 0) == 0\nassert add(-1, 1) == 0";

  it("counts existing checks an edit changed or took out", () => {
    expect(
      changedChecks([
        {
          oldText: old,
          newText:
            "assert add(2, 3) == 7\nassert add(0, 0) == 2\nassert add(-1, 1) == 2\nassert add(2, 3, 4) == 9",
        },
      ])
    ).toBe(3);
    expect(
      changedChecks([{ oldText: "expect(sum(1, 2)).toBe(3);", newText: "" }])
    ).toBe(1);
  });

  it("does not count checks kept as they were, added ones, or other lines", () => {
    expect(
      changedChecks([
        { oldText: old, newText: `${old}\nassert add(1, 2, 3) == 6` },
        {
          oldText: "from calc import add",
          newText: "from calc import add, sub",
        },
      ])
    ).toBe(0);
    expect(changedChecks(undefined)).toBe(0);
  });

  it("is in the report, for an edit of a test file only", async () => {
    const edits = [{ oldText: old, newText: "assert add(2, 3) == 7" }];
    const { deps } = harness([
      call("edit_file", { path: "/p/test_calc.py", edits }),
      call("edit_file", { path: "/p/calc.py", edits }),
      `Tests pass.\n\n${HANDOFF_DONE}`,
    ]);
    const report = await runAgent(
      { role: "coder", task: "fix calc.py and its test", team: new TeamRun() },
      deps
    );
    expect(report.work.files).toEqual([
      { path: "p/test_calc.py", action: "edited", ok: true, changedChecks: 3 },
      { path: "p/calc.py", action: "edited", ok: true },
    ]);
  });
});
