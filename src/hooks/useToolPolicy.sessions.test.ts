import { describe, expect, it } from "vitest";
import { resolveToolPolicy } from "./useToolPolicy";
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

describe("chat sessions", () => {
  const web: ToolDefinition = {
    name: "web_search",
    description: "web_search",
    serverName: "web",
    parameters: [],
    annotations: { readOnlyHint: true },
  };

  it("offer the web tools but not the file tools, which belong to Code", () => {
    const p = resolveToolPolicy({
      mode: "auto",
      allowedTools: ALL_ALLOWED,
      serverTools: [...SERVER_TOOLS, web],
      webSearchEnabled: true,
      fileTools: false,
    });
    expect(names(p.advertisedTools)).toEqual(["web_search"]);
    expect(p.allows("read_file")).toBe(false);
    expect(p.allows("web_search")).toBe(true);
  });

  it("offer SHIELD's memory, in every mode, even with web search off", () => {
    const memory: ToolDefinition = {
      name: "search_memory",
      description: "search_memory",
      serverName: "memory",
      parameters: [],
      annotations: { readOnlyHint: true },
    };
    for (const mode of ["ask", "auto", "plan", "readonly"] as const) {
      const p = resolveToolPolicy({
        mode,
        allowedTools: [],
        serverTools: [...SERVER_TOOLS, web, memory],
        webSearchEnabled: false,
        fileTools: false,
      });
      expect(names(p.advertisedTools)).toEqual(["search_memory"]);
      expect(p.decide({ name: "search_memory" })).toBe(
        mode === "ask" ? "ask" : "run"
      );
    }
  });

  it("keep the memory search from a model the memory is not shared with", () => {
    const tool = (name: string): ToolDefinition => ({
      name,
      description: name,
      serverName: "memory",
      parameters: [],
      annotations: { readOnlyHint: true },
    });
    const p = resolveToolPolicy({
      mode: "auto",
      allowedTools: [],
      serverTools: [
        tool("search_memory"),
        tool("open_memory"),
        tool("remember"),
      ],
      fileTools: false,
      memoryTools: false,
    });
    // remember only adds a note, so it stays
    expect(names(p.advertisedTools)).toEqual(["remember"]);
    expect(p.allows("open_memory")).toBe(false);
  });

  it("offer the plan in code sessions only, running in every mode", () => {
    const plan: ToolDefinition = {
      name: "update_plan",
      description: "update_plan",
      serverName: "plan",
      parameters: [],
      annotations: { readOnlyHint: true },
    };
    for (const mode of ["ask", "auto", "plan", "readonly"] as const) {
      const code = resolveToolPolicy({
        mode,
        allowedTools: [],
        serverTools: [...SERVER_TOOLS, plan],
        fileTools: true,
      });
      expect(names(code.advertisedTools)).toEqual(["update_plan"]);
      expect(code.decide({ name: "update_plan" })).toBe("run");
      const chat = resolveToolPolicy({
        mode,
        allowedTools: [],
        serverTools: [...SERVER_TOOLS, plan],
        fileTools: false,
      });
      expect(chat.allows("update_plan")).toBe(false);
    }
  });

  it("offer nothing with web search off", () => {
    const p = resolveToolPolicy({
      mode: "auto",
      allowedTools: ALL_ALLOWED,
      serverTools: [...SERVER_TOOLS, web],
      webSearchEnabled: false,
      fileTools: false,
    });
    expect(p.advertisedTools).toEqual([]);
  });
});

describe("the terminal (run_command)", () => {
  const terminal: ToolDefinition = {
    name: "run_command",
    description: "run_command",
    serverName: "terminal",
    parameters: [],
    annotations: { readOnlyHint: false },
  };
  const policy = (
    mode: "ask" | "auto" | "plan" | "readonly",
    fileTools = true
  ) =>
    resolveToolPolicy({
      mode,
      allowedTools: ALL_ALLOWED,
      serverTools: [...SERVER_TOOLS, terminal],
      fileTools,
    });
  const run = (command: string) => ({
    name: "run_command",
    arguments: { command },
  });

  it("is offered in a code session only", () => {
    expect(names(policy("auto").advertisedTools)).toContain("run_command");
    expect(policy("auto").allows("run_command")).toBe(true);
    expect(names(policy("auto", false).advertisedTools)).not.toContain(
      "run_command"
    );
    expect(policy("auto", false).allows("run_command")).toBe(false);
  });

  it("is offered in read-only mode, where read-only commands still run", () => {
    expect(names(policy("readonly").advertisedTools)).toContain("run_command");
    expect(names(policy("readonly").advertisedTools)).not.toContain(
      "write_file"
    );
  });

  it("runs any command in Auto and Ask unless it deletes", () => {
    for (const mode of ["auto", "ask"] as const) {
      expect(policy(mode).decide(run("git status"))).toBe("run");
      expect(policy(mode).decide(run("npm test"))).toBe("run");
      expect(policy(mode).decide(run("pip install -e ."))).toBe("run");
      expect(policy(mode).decide(run("rm -rf build"))).toBe("ask");
      expect(policy(mode).decide(run("git reset --hard"))).toBe("ask");
    }
  });

  it("runs read-only commands in Plan and Read-only and refuses the rest", () => {
    for (const mode of ["plan", "readonly"] as const) {
      expect(policy(mode).decide(run("git diff"))).toBe("run");
      expect(policy(mode).decide(run("npm test"))).toBe("block");
    }
  });
});
