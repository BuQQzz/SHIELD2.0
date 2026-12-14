import { describe, expect, it, vi } from "vitest";
import { runAgent, type AgentRunDeps } from "./agentRunner";
import { TeamRun } from "./team";
import type { AgentEvent } from "./events";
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
  describe("events for the Team panel", () => {
    const withEvents = (
      replies: string[],
      options: Parameters<typeof harness>[1] = {}
    ) => {
      const h = harness(replies, options);
      const events: AgentEvent[] = [];
      h.deps.onEvent = (event) => events.push(event);
      return { ...h, events };
    };

    it("leaves a stray think tag out of what the agent said", async () => {
      const { deps, events } = withEvents([
        `</think>\n\n${call("read_text_file", { path: "/p/a.js" })}`,
        `</think>\nRead it.\n\n${HANDOFF_DONE}`,
      ]);
      const report = await runAgent(
        { role: "coder", task: "fix it", team: new TeamRun() },
        deps
      );
      const said = events.flatMap((e) => (e.type === "reply" ? [e.text] : []));
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^Read it\.\n\nHANDOFF/);
      expect(report.summary).toBe("Read it.");
    });

    it("reports a run from start to end: session, what the agent said, each tool and its result", async () => {
      const { deps, events } = withEvents([
        `Let me look.\n${call("read_text_file", { path: "/p/a.js" })}`,
        call("run_command", { command: "./test.sh", reason: "x" }, "terminal"),
        `All good.\n\n${HANDOFF_DONE}`,
      ]);
      const report = await runAgent(
        { role: "coder", task: "fix it", team: new TeamRun() },
        deps
      );

      expect(events.map((e) => e.type)).toEqual([
        "start",
        "session",
        "reply",
        "tool",
        "result",
        "context",
        "tool",
        "result",
        "context",
        "reply",
        "end",
      ]);
      expect(events[0]).toMatchObject({
        type: "start",
        runId: report.handoffId,
        role: "coder",
        task: "fix it",
      });
      expect(events[1]).toMatchObject({ type: "session", sessionId: "s1" });
      // the agent's words, with the tool-call markup left out
      expect(events[2]).toMatchObject({ type: "reply", text: "Let me look." });
      expect(events[3]).toMatchObject({
        type: "tool",
        tool: "read_text_file",
        target: "/p/a.js",
        callId: `${report.handoffId}-1`,
      });
      expect(events[4]).toMatchObject({
        type: "result",
        callId: `${report.handoffId}-1`,
        ok: true,
        refused: false,
      });
      expect(events[6]).toMatchObject({
        type: "tool",
        tool: "run_command",
        target: "./test.sh",
      });
      expect(events.at(-1)).toMatchObject({
        type: "end",
        status: "DONE",
        summary: "All good.",
        steps: 2,
        workLines: expect.arrayContaining(["- commands: ./test.sh -> exit 0"]),
      });
    });

    it("marks a call SHIELD refused, and says why", async () => {
      const { deps, events } = withEvents([
        call("edit_file", { path: "/p/add.sh", edits: [] }),
        HANDOFF_DONE,
      ]);
      await runAgent({ role: "tester", task: "t", team: new TeamRun() }, deps);
      const result = events.find((e) => e.type === "result");
      expect(result).toMatchObject({ ok: false, refused: true });
      expect((result as { text: string }).text).toContain(
        "only create or change test files"
      );
    });

    it("marks a call the user denied as refused, and records it", async () => {
      // The user denied a coder's list_directory in Ask mode; the panel
      // showed it as failed (2026-10-24)
      const { deps, events } = withEvents(
        [call("list_directory", { path: "/p" }), HANDOFF_DONE],
        {
          execute: async () => ({
            success: false,
            error: "User denied permission",
          }),
        }
      );
      const report = await runAgent(
        { role: "coder", task: "t", team: new TeamRun() },
        deps
      );
      expect(events.find((e) => e.type === "result")).toMatchObject({
        ok: false,
        refused: true,
      });
      expect(report.work.refused).toEqual([
        "coder list_directory /p (denied by the user)",
      ]);
    });

    it("reports the checkpoint and the context as it grows", async () => {
      const { deps, events } = withEvents(
        [
          call("read_text_file", { path: "/p/a.js" }),
          "HANDOFF\nSTATUS: PARTIAL\nNEXT: more",
        ],
        { used: () => 24000 }
      );
      await runAgent({ role: "coder", task: "t", team: new TeamRun() }, deps);
      expect(events.find((e) => e.type === "context")).toMatchObject({
        percent: expect.any(Number),
      });
      expect(events.find((e) => e.type === "checkpoint")).toBeDefined();
      expect(events.at(-1)).toMatchObject({ type: "end", status: "PARTIAL" });
    });

    it("ends the run's story even when the session cannot open", async () => {
      const { deps, events } = withEvents([], {
        openSession: async () => {
          throw new Error("no llama-server");
        },
      });
      await runAgent({ role: "coder", task: "t", team: new TeamRun() }, deps);
      expect(events.map((e) => e.type)).toEqual(["start", "end"]);
      expect(events[1]).toMatchObject({
        status: "FAILED",
        reason: "no llama-server",
      });
    });

    it("names the hand-off a continued run starts from", async () => {
      const team = new TeamRun();
      const earlier = {
        id: "h1",
        role: "coder" as const,
        task: "old",
        status: "PARTIAL" as const,
        finished: true,
        parsed: { found: false, done: "", inProgress: "", next: "", notes: "" },
        work: { files: [], commands: [], refused: [] },
      };
      team.saveHandoff(earlier);
      const { deps, events } = withEvents([HANDOFF_DONE]);
      await runAgent(
        { role: "coder", task: "go on", team, continueFrom: earlier },
        deps
      );
      expect(events[0]).toMatchObject({ type: "start", continuesFrom: "h1" });
    });

    it("is not disturbed by a listener that throws", async () => {
      const { deps } = withEvents([HANDOFF_DONE]);
      deps.onEvent = () => {
        throw new Error("render failed");
      };
      const report = await runAgent(
        { role: "coder", task: "t", team: new TeamRun() },
        deps
      );
      expect(report.status).toBe("DONE");
    });
  });
});
