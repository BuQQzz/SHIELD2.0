import { describe, expect, it, vi } from "vitest";
import { runAgent, type AgentRunDeps } from "./agentRunner";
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
  // The permission bar names the agent that is asking (2026-10-22)
  it("tells the app which role makes each call", async () => {
    const roles: (string | undefined)[] = [];
    const { deps } = harness(
      [
        call("read_text_file", { path: "/p/a.sh" }),
        `Looked.\n\n${HANDOFF_DONE}`,
      ],
      {
        execute: async (_call, context) => {
          roles.push(context?.role);
          return ok("done");
        },
      }
    );
    await runAgent({ role: "reviewer", task: "t", team: new TeamRun() }, deps);
    expect(roles).toEqual(["reviewer"]);
  });

  it("opens the session with the role's native tools, when there are any", async () => {
    const opened: { prompt: string; tools: unknown }[] = [];
    const { deps } = harness([`Done.\n\n${HANDOFF_DONE}`], {
      openSession: async (prompt, tools) => {
        opened.push({ prompt, tools });
        return "s1";
      },
    });
    const readTool = { name: "read_text_file", description: "Read a file" };
    await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      {
        ...deps,
        nativeToolsFor: (spec) => (spec.role === "coder" ? [readTool] : []),
      }
    );
    await runAgent({ role: "tester", task: "t", team: new TeamRun() }, deps);
    expect(opened).toEqual([
      { prompt: "PROMPT for coder", tools: [readTool] },
      { prompt: "PROMPT for tester", tools: [] },
    ]);
  });

  it("runs a task through the tool loop and reports what SHIELD saw", async () => {
    const { deps, sent, executed } = harness([
      call("edit_file", {
        path: "/p/add.sh",
        edits: [{ oldText: "-", newText: "+" }],
      }),
      call(
        "run_command",
        { command: "./test.sh", reason: "check" },
        "terminal"
      ),
      `Fixed and checked.\n\n${HANDOFF_DONE}`,
    ]);
    const team = new TeamRun();

    const report = await runAgent(
      { role: "coder", task: "fix add.sh", team },
      deps
    );

    expect(report.status).toBe("DONE");
    expect(report.summary).toBe("Fixed and checked.");
    expect(report.parsed.done).toBe("changed add.sh");
    expect(report.steps).toBe(2);
    expect(report.work.files).toEqual([
      { path: "p/add.sh", action: "edited", ok: true },
    ]);
    expect(report.work.commands).toEqual([
      { command: "./test.sh", exitCode: 0, suspectLines: 0 },
    ]);
    expect(executed).toHaveLength(2);
    // the session got the task first, and a context meter after each result
    expect(sent[0]).toContain("TASK:\nfix add.sh");
    expect(sent[1]).toMatch(/\[Context: \d+% used\]$/);
    expect(deps.closeSession).toHaveBeenCalledWith("s1");
    expect(team.getHandoff(report.handoffId)?.status).toBe("DONE");
  });

  it("refuses what the role may not do, and says so, without running it", async () => {
    const { deps, sent, executed } = harness([
      call("edit_file", { path: "/p/add.sh", edits: [] }),
      `I could not edit the source.\n\n${HANDOFF_DONE}`,
    ]);

    const report = await runAgent(
      { role: "tester", task: "test add.sh", team: new TeamRun() },
      deps
    );

    expect(executed).toEqual([]);
    expect(sent[1]).toContain(
      "Not run: The tester may only create or change test files"
    );
    expect(report.work.refused).toEqual(["tester edit_file p/add.sh"]);
    expect(report.work.files).toEqual([]);
  });

  it("lets the tester write a test file", async () => {
    const { deps, executed } = harness([
      call("write_file", { path: "/p/test_add.sh", content: "x" }),
      HANDOFF_DONE,
    ]);
    const report = await runAgent(
      { role: "tester", task: "t", team: new TeamRun() },
      deps
    );
    expect(executed).toHaveLength(1);
    expect(report.work.files[0]).toMatchObject({
      path: "p/test_add.sh",
      action: "written",
      ok: true,
    });
  });

  it("caps commands per role", async () => {
    const replies = Array.from({ length: 9 }, (_, i) =>
      call(
        "run_command",
        { command: `npm test -- run${i}`, reason: "x" },
        "terminal"
      )
    );
    const { deps, executed, sent } = harness([...replies, HANDOFF_DONE]);

    const report = await runAgent(
      { role: "tester", task: "t", team: new TeamRun() },
      deps
    );

    expect(executed).toHaveLength(6); // the tester's limit
    expect(sent.join("\n")).toContain(
      "you have run 6 commands, the most a tester may"
    );
    expect(
      report.work.refused.some((r) => r.includes("over the limit of 6"))
    ).toBe(true);
  });

  it("records exit codes and output that looked like failures", async () => {
    const { deps } = harness(
      [
        call("run_command", { command: "./t.sh", reason: "x" }, "terminal"),
        call("run_command", { command: "./u.sh", reason: "x" }, "terminal"),
        HANDOFF_DONE,
      ],
      {
        execute: vi
          .fn()
          .mockResolvedValueOnce(ok("Exit code 1 · 0.0 s\nFAIL add"))
          .mockResolvedValueOnce(
            ok(
              "Exit code 0 · 0.0 s\n✗ x\n\n[Exit code 0, but 2 lines of the output look like failures. Fix them]"
            )
          ),
      }
    );

    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );

    expect(report.work.commands).toEqual([
      { command: "./t.sh", exitCode: 1, suspectLines: 0 },
      { command: "./u.sh", exitCode: 0, suspectLines: 2 },
    ]);
  });

  it("marks a failed edit as not ok", async () => {
    const { deps } = harness(
      [call("edit_file", { path: "/p/a.js", edits: [] }), HANDOFF_DONE],
      { execute: async () => ({ success: false, error: "no exact match" }) }
    );
    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );
    expect(report.work.files).toEqual([
      { path: "p/a.js", action: "edited", ok: false },
    ]);
  });

  it("stops at the checkpoint, asks for the hand-off, and reports PARTIAL", async () => {
    const { deps, sent, thinking, executed } = harness(
      [
        call("read_text_file", { path: "/p/a.js" }),
        // told to stop, it keeps calling tools twice
        call("read_text_file", { path: "/p/b.js" }),
        call("read_text_file", { path: "/p/c.js" }),
        "HANDOFF\nSTATUS: PARTIAL\nDONE: read a.js\nNEXT: read b.js and c.js, then fix the bug",
      ],
      { used: () => 24000, size: 32768 } // 73%
    );

    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );

    expect(sent[1]).toMatch(/\[Context: 7\d% used\]/);
    expect(sent[1]).toContain("Stop working now");
    expect(executed).toHaveLength(1); // only the read before the checkpoint ran
    expect(sent.at(-1)).toContain("stop here. Do not call any tool");
    // the report request alone is sent without thought
    expect(thinking.at(-1)).toBe(false);
    expect(thinking.slice(0, -1).every((t) => t === undefined)).toBe(true);
    expect(report.status).toBe("PARTIAL");
    expect(report.reason).toBe("its context reached 70%");
    expect(report.parsed.next).toBe("read b.js and c.js, then fix the bug");
  });

  // Seen live (2026-10-20): a reviewer ended on <server>filesystem</tool>, which
  // parses as plain text, so it "finished" with no findings, and the
  // orchestrator told the user the review had confirmed everything was correct.
  // Now the call is answered with what was wrong, and the agent goes on.
  it("tells an agent its tool call had no tool name, and it carries on to a report", async () => {
    const malformed =
      '<tool_call>\n<server>filesystem</tool>\n<arguments>{"path":"/p/test.sh"}</arguments>\n</tool_call>';
    const { deps, sent } = harness([
      call("read_text_file", { path: "/p/a.sh" }),
      malformed,
      "One problem: test_negative.sh line 2 has mangled quotes in cd.\n\nHANDOFF\nSTATUS: DONE\nDONE: reviewed both files\nNOTES: the cd line fails",
    ]);

    const report = await runAgent(
      { role: "reviewer", task: "review", team: new TeamRun() },
      deps
    );

    expect(sent.at(-1)).toContain("no <tool> element");
    expect(report.status).toBe("DONE");
    expect(report.summary).toBe(
      "One problem: test_negative.sh line 2 has mangled quotes in cd."
    );
    expect(report.parsed.notes).toBe("the cd line fails");
    expect(report.reason).toBeUndefined();
  });
});
