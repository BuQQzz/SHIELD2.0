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
  // Live: a thinking model spent its whole reply on thought and said nothing
  it("asks once more, shorter, when the report request gets an empty reply", async () => {
    const { deps, sent } = harness([
      call("read_text_file", { path: "/p/a.js" }),
      "",
      "",
      "Ran it, exit 0.\n\nHANDOFF\nSTATUS: DONE\nDONE: ran the tests",
    ]);
    const report = await runAgent(
      { role: "tester", task: "t", team: new TeamRun() },
      deps
    );
    expect(sent.at(-1)).toContain("your last reply was empty");
    expect(report.status).toBe("DONE");
    expect(report.summary).toBe("Ran it, exit 0.");
  });

  it("keeps what an agent said in prose when it never writes the block, and says so", async () => {
    const { deps } = harness(["Looks fine to me, no issues."]);
    const report = await runAgent(
      { role: "reviewer", task: "review", team: new TeamRun() },
      deps
    );
    expect(report.status).toBe("DONE");
    expect(report.summary).toBe("Looks fine to me, no issues.");
    expect(report.parsed.found).toBe(false);
    expect(report.reason).toContain("wrote no HANDOFF block");
  });

  // Live (2026-10-25): a coder misread calc.py as calcul.py, stopped, and
  // was filed DONE with no file changed; the orchestrator took it as made
  it("does not file a coder DONE when it was asked for a change and changed nothing", async () => {
    const { deps } = harness([
      call("read_text_file", { path: "/p/calcul.py" }),
      `I need to fix the path.\n\n${HANDOFF_DONE}`,
    ]);
    const report = await runAgent(
      {
        role: "coder",
        task: "Make add in calc.py take a third number",
        team: new TeamRun(),
      },
      deps
    );
    expect(report.status).toBe("PARTIAL");
    expect(report.reason).toContain("changed no file");

    // a coder only asked to look, or a reviewer, is done as before
    const look = harness([`Read it.\n\n${HANDOFF_DONE}`]);
    const read = await runAgent(
      {
        role: "coder",
        task: "Read calc.py and say what add returns",
        team: new TeamRun(),
      },
      look.deps
    );
    expect(read.status).toBe("DONE");
  });

  it("never reports DONE for an agent that said nothing", async () => {
    const { deps } = harness([""]);
    const report = await runAgent(
      { role: "reviewer", task: "review", team: new TeamRun() },
      deps
    );
    expect(report.status).toBe("PARTIAL");
    expect(report.summary).toBe("");
    expect(report.reason).toBe("it ended without a report");
  });

  it("hands over at a different threshold when the caller sets one", async () => {
    const { deps, sent } = harness(
      [
        call("read_text_file", { path: "/p/a.js" }),
        "HANDOFF\nSTATUS: PARTIAL\nNEXT: carry on",
      ],
      { used: () => 9000, size: 32768 } // ~28%
    );
    deps.checkpointAt = 0.25;
    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );
    expect(sent[1]).toContain("your context is 25% full");
    expect(report.reason).toBe("its context reached 25%");
    expect(report.status).toBe("PARTIAL");
  });

  it("reports PARTIAL when it runs out of steps while still working", async () => {
    // a different file each time, so no call repeats
    const replies = Array.from({ length: 40 }, (_, i) =>
      call("read_text_file", { path: `/p/f${i}.js` })
    );
    const { deps, sent } = harness([...replies.slice(0, 40)]);
    // the final HANDOFF_REQUEST reply is also a tool call; the parse then finds no block
    const report = await runAgent(
      { role: "reviewer", task: "t", team: new TeamRun() },
      deps
    );

    expect(report.status).toBe("PARTIAL");
    expect(report.reason).toBe("it used all 12 steps it is allowed");
    expect(sent.at(-1)).toContain("stop here");
    expect(report.parsed.found).toBe(false);
  });

  it("accepts a finished agent even after the checkpoint notice", async () => {
    const { deps } = harness(
      [call("read_text_file", { path: "/p/a.js" }), HANDOFF_DONE],
      { used: () => 25000 }
    );
    const report = await runAgent(
      { role: "reviewer", task: "t", team: new TeamRun() },
      deps
    );
    expect(report.status).toBe("DONE");
    expect(report.reason).toBeUndefined();
  });

  it("keeps a hand-off from the first step, so a run whose model dies can be continued", async () => {
    const team = new TeamRun();
    let turn = 0;
    const { deps } = harness([
      call("write_file", { path: "/p/a.js", content: "x" }),
    ]);
    deps.chat = async () => {
      turn += 1;
      if (turn === 1)
        return call("write_file", { path: "/p/a.js", content: "x" });
      throw new Error("llama-server exited");
    };

    const report = await runAgent(
      { role: "coder", task: "build it", team },
      deps
    );

    expect(report.status).toBe("FAILED");
    expect(report.reason).toContain("llama-server exited");
    // what the agent did before the model died is still known
    const stored = team.getHandoff(report.handoffId);
    expect(stored?.status).toBe("PARTIAL");
    expect(stored?.work.files).toEqual([
      { path: "p/a.js", action: "written", ok: true },
    ]);
    expect(report.work.files).toHaveLength(1);
    expect(deps.closeSession).toHaveBeenCalled();
  });

  it("feeds a tool that throws back to the agent as an error and carries on", async () => {
    const { deps, sent } = harness(
      [call("read_text_file", { path: "/p/a.js" }), HANDOFF_DONE],
      {
        execute: async () => {
          throw new Error("tool layer crashed");
        },
      }
    );
    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );
    expect(sent[1]).toContain("tool layer crashed");
    expect(report.status).toBe("DONE");
  });

  it("reports FAILED, with the reason, when no session can be opened", async () => {
    const { deps } = harness([], {
      openSession: async () => {
        throw new Error("Agent teams need a model that runs on llama-server");
      },
    });
    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );
    expect(report.status).toBe("FAILED");
    expect(report.reason).toContain("llama-server");
    expect(deps.closeSession).not.toHaveBeenCalled();
  });

  it("ends the run PARTIAL when the user stops it", async () => {
    let stopped = false;
    const { deps } = harness(
      [
        call("read_text_file", { path: "/p/a.js" }),
        call("read_text_file", { path: "/p/b.js" }),
      ],
      {
        isStopped: () => stopped,
        execute: async () => {
          stopped = true;
          return ok("done");
        },
      }
    );
    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );
    expect(report.status).toBe("PARTIAL");
    expect(report.reason).toBe("the user stopped it");
  });

  it("gives the agent what the user sent while it worked, with its next result", async () => {
    const waiting = ["use pytest"];
    const { deps, sent } = harness([
      call("read_text_file", { path: "/p/a.js" }),
      call("read_text_file", { path: "/p/b.js" }),
      `Read both.\n\n${HANDOFF_DONE}`,
    ]);
    deps.takeSteer = () => waiting.splice(0);
    const report = await runAgent(
      { role: "coder", task: "t", team: new TeamRun() },
      deps
    );
    expect(sent[1]).toContain('while you were working: "use pytest"');
    // Once: the next result does not carry it again
    expect(sent[2]).not.toContain("use pytest");
    expect(report.steered).toEqual(["use pytest"]);
  });
});
