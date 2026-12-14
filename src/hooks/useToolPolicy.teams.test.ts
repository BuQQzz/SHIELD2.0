import { describe, expect, it } from "vitest";
import { resolveToolPolicy } from "./useToolPolicy";
import { runCommandTool } from "../../electron/services/terminalTool";
import type { ToolDefinition } from "@/types/prompts";

const tool = (name: string): ToolDefinition => ({
  name,
  description: name,
  serverName: "filesystem",
  parameters: [],
});

const SERVER_TOOLS = [
  tool("read_file"),
  tool("list_directory"),
  tool("search_files"),
  tool("write_file"),
  tool("edit_file"),
];

const ALL_ALLOWED = SERVER_TOOLS.map((t) => t.name);

const names = (tools: ToolDefinition[]) => tools.map((t) => t.name);

describe("agent teams", () => {
  const withServer = (serverName: string, name: string): ToolDefinition => ({
    ...tool(name),
    serverName,
  });
  const TEAM_TOOLS = [
    ...SERVER_TOOLS,
    withServer("terminal", "run_command"),
    withServer("web", "web_search"),
    withServer("memory", "search_memory"),
    withServer("plan", "update_plan"),
    withServer("agents", "delegate"),
  ];
  const resolve = (
    teamMode: boolean,
    mode: "ask" | "auto" | "plan" | "readonly" = "auto"
  ) =>
    resolveToolPolicy({
      mode,
      allowedTools: ALL_ALLOWED,
      serverTools: TEAM_TOOLS,
      webSearchEnabled: true,
      teamMode,
    });

  // The orchestrator stalled on update_plan in five live runs; its plan is
  // built from its delegations instead
  it("offers the orchestrator delegate and nothing else - not even the plan", () => {
    const policy = resolve(true);
    expect(names(policy.advertisedTools)).toEqual(["delegate"]);
    for (const blocked of [
      "update_plan",
      "read_file",
      "write_file",
      "edit_file",
      "run_command",
      "web_search",
      "search_memory",
    ]) {
      expect(policy.allows(blocked)).toBe(false);
    }
    expect(policy.allows("delegate")).toBe(true);
  });

  it("runs delegate without asking in every mode: what the agent then does is decided by the worker policy", () => {
    for (const mode of ["ask", "auto", "plan", "readonly"] as const) {
      expect(resolve(true, mode).decide({ name: "delegate" })).toBe("run");
    }
  });

  it("never offers delegate outside team mode", () => {
    const policy = resolve(false);
    expect(names(policy.advertisedTools)).not.toContain("delegate");
    expect(policy.allows("delegate")).toBe(false);
    // and the worker policy keeps every tool the orchestrator lost
    expect(policy.allows("write_file")).toBe(true);
    expect(policy.allows("run_command")).toBe(true);
  });

  it("is not offered to a chat, which has no file tools", () => {
    const policy = resolveToolPolicy({
      mode: "auto",
      allowedTools: ALL_ALLOWED,
      serverTools: TEAM_TOOLS,
      fileTools: false,
      teamMode: true,
    });
    expect(names(policy.advertisedTools)).toEqual([]);
  });
});

describe("background jobs", () => {
  const terminal = (name: string, extra: Partial<ToolDefinition> = {}) => ({
    ...tool(name),
    serverName: "terminal",
    ...extra,
  });
  const serverTools = [
    terminal("run_command", {
      description: runCommandTool("/bin/bash").description,
      inputSchema: runCommandTool("/bin/bash").inputSchema,
    }),
    terminal("command_output", { annotations: { readOnlyHint: true } }),
    terminal("stop_command"),
  ];
  const policy = (backgroundJobs: boolean, mode: "auto" | "ask" = "auto") =>
    resolveToolPolicy({
      mode,
      allowedTools: [],
      serverTools,
      backgroundJobs,
    });

  it("are offered to a cloud model and run without asking", () => {
    const cloud = policy(true, "ask");
    expect(names(cloud.advertisedTools)).toEqual([
      "bash",
      "command_output",
      "stop_command",
    ]);
    expect(cloud.decide({ name: "command_output" })).toBe("run");
    expect(cloud.decide({ name: "stop_command" })).toBe("run");
  });

  // The user's call (2026-11-24): the terminal models know
  it("gives a cloud model bash, and its calls reach the policy as run_command", () => {
    const cloud = policy(true, "ask");
    const bash = cloud.advertisedTools[0]!;
    expect(bash.serverName).toBe("terminal");
    expect(bash.description).toContain("set run_in_background: true instead");
    expect(bash.description).not.toContain("set background: true");
    expect(
      Object.keys(
        (bash.inputSchema as { properties: Record<string, unknown> }).properties
      )
    ).toEqual(["command", "description", "timeout", "run_in_background"]);
    expect(cloud.allows("run_command")).toBe(true);
    expect(
      policy(true, "auto").decide({
        name: "run_command",
        arguments: { command: "npm test" },
      })
    ).toBe("run");
  });

  it("are left out for a local model, with run_command as it was", () => {
    const local = policy(false);
    expect(names(local.advertisedTools)).toEqual(["run_command"]);
    const run = local.advertisedTools[0]!;
    expect(run.description).toContain(
      "no servers, watch modes or prompts for input. Output is cut"
    );
    expect(run.description).not.toContain("background");
    expect(
      Object.keys(
        (run.inputSchema as { properties: Record<string, unknown> }).properties
      )
    ).toEqual(["command", "reason", "timeout_seconds"]);
  });
});

describe("useToolPolicy", () => {
  // The hook passed every input but backgroundJobs on, so the cloud
  // terminal was never offered in the app (2026-11-24)
  it("passes every input on to the policy", async () => {
    const { renderHook } = await import("@testing-library/react");
    const { useToolPolicy } = await import("./useToolPolicy");
    const serverTools = [
      {
        ...tool("run_command"),
        serverName: "terminal",
        description: runCommandTool("/bin/bash").description,
        inputSchema: runCommandTool("/bin/bash").inputSchema,
      },
    ];
    const { result } = renderHook(() =>
      useToolPolicy({
        mode: "auto",
        allowedTools: [],
        serverTools,
        backgroundJobs: true,
      })
    );
    expect(names(result.current.advertisedTools)).toEqual(["bash"]);
  });
});
