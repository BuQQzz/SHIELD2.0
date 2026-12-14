import { describe, it, expect } from "vitest";
import {
  buildSystemPrompt,
  dateLine,
  generateMCPToolPrompt,
  generateNativeToolPrompt,
  SEE_IT_THROUGH,
} from "./systemPrompts";
import type { SystemPromptConfig, ToolDefinition } from "../types/prompts";

const baseConfig: SystemPromptConfig = {
  modelFamily: "qwen",
  capabilities: [],
  mcpEnabled: true,
};

const tools: ToolDefinition[] = [
  {
    name: "search_files",
    description: "Recursively search for files matching a pattern",
    serverName: "filesystem",
    parameters: [
      {
        name: "path",
        type: "string",
        description: "Root to search",
        required: true,
      },
      {
        name: "pattern",
        type: "string",
        description: "Glob pattern",
        required: true,
      },
    ],
  },
  {
    name: "fetch",
    description: "Fetch a URL",
    serverName: "web",
    parameters: [
      {
        name: "url",
        type: "string",
        description: "URL to fetch",
        required: true,
      },
    ],
  },
];

describe("check-your-work rule", () => {
  const editFile: ToolDefinition = {
    name: "edit_file",
    description: "Edit a file",
    serverName: "filesystem",
    parameters: [],
  };
  const runCommand: ToolDefinition = {
    name: "run_command",
    description: "Run a command",
    serverName: "terminal",
    parameters: [],
  };

  it("tells a cloud model to see a long request through, not a local one", () => {
    expect(generateNativeToolPrompt([runCommand])).not.toContain(
      SEE_IT_THROUGH
    );
    expect(generateNativeToolPrompt([runCommand], [], false, true)).toContain(
      SEE_IT_THROUGH
    );
    // Plan mode only plans
    expect(
      generateNativeToolPrompt([runCommand], [], true, true)
    ).not.toContain(SEE_IT_THROUGH);
  });

  it("comes with the terminal, numbered after the rules before it", () => {
    expect(generateMCPToolPrompt([editFile, runCommand])).toContain(
      "8. **CHECK YOUR WORK**"
    );
    expect(generateMCPToolPrompt([runCommand])).toContain(
      "6. **CHECK YOUR WORK**"
    );
    expect(generateNativeToolPrompt([runCommand])).toContain(
      "run its tests or the script with run_command"
    );
    expect(generateMCPToolPrompt([runCommand])).toContain(
      "Test with throwaway data, such as a temporary file or folder, never the user's own data files."
    );
  });

  it("is left out without the terminal", () => {
    expect(generateMCPToolPrompt([editFile])).not.toContain("CHECK YOUR WORK");
    expect(generateNativeToolPrompt([editFile])).not.toContain("run_command");
  });

  it("asks for a plan when update_plan is offered, numbered last", () => {
    const updatePlan: ToolDefinition = {
      name: "update_plan",
      description: "Keep the plan",
      serverName: "plan",
      parameters: [],
    };
    expect(generateMCPToolPrompt([editFile, runCommand, updatePlan])).toContain(
      "9. **KEEP A PLAN** - For a task with several steps"
    );
    expect(generateMCPToolPrompt([updatePlan])).toContain("6. **KEEP A PLAN**");
    expect(generateNativeToolPrompt([updatePlan])).toContain(
      "first call update_plan with 3-7 short steps"
    );
    expect(generateMCPToolPrompt([editFile])).not.toContain("KEEP A PLAN");
  });

  // Qwen3-Coder wrote the file's quotes as &quot; and its edit never matched
  it("asks for quotes escaped the JSON way", () => {
    expect(generateMCPToolPrompt([editFile])).toContain("never &quot;");
  });
});

describe("web search section", () => {
  const webSearch: ToolDefinition = {
    name: "web_search",
    description: "Search the web",
    serverName: "web",
    parameters: [],
  };

  it("is included when the web_search tool is offered", () => {
    const { prompt, includedModules } = buildSystemPrompt({
      ...baseConfig,
      availableTools: [...tools, webSearch],
    });
    expect(includedModules).toContain("web-search");
    expect(prompt).toContain("fetch_page");
    // "Newest" was answered from the first release article found
    expect(prompt).toContain("check a page that lists the releases");
  });

  it("is left out when web search is off (no web tools offered)", () => {
    const { prompt, includedModules } = buildSystemPrompt({
      ...baseConfig,
      availableTools: tools,
    });
    expect(includedModules).not.toContain("web-search");
    expect(prompt).not.toContain("## Web Search");
  });
});

describe("today's date", () => {
  const today = new Date(2026, 9, 29);

  it("ends every prompt with today's date, custom ones too", () => {
    for (const customPrompt of [undefined, "You are my helper."]) {
      const { prompt, includedModules } = buildSystemPrompt({
        modelFamily: "generic",
        capabilities: [],
        customPrompt,
        today,
      });
      expect(prompt.trimEnd().split("\n").at(-1)).toBe(dateLine(today).trim());
      expect(includedModules).toContain("date");
    }
  });

  it("names the weekday, month, day and year", () => {
    expect(dateLine(today)).toContain("Thursday, October 29, 2026");
  });
});

describe("the check-your-work rule names the model's terminal", () => {
  it("says bash to a model that has bash", async () => {
    const { generateNativeToolPrompt } = await import("./systemPrompts");
    const tool = (name: string) => ({
      name,
      description: name,
      serverName: "terminal",
      inputSchema: { type: "object" },
    });
    expect(generateNativeToolPrompt([tool("bash")], [])).toContain(
      "run its tests or the script with bash"
    );
    expect(generateNativeToolPrompt([tool("run_command")], [])).toContain(
      "run its tests or the script with run_command"
    );
  });
});
