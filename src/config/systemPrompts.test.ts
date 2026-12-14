import { describe, it, expect } from "vitest";
import {
  buildSystemPrompt,
  generateMCPToolPrompt,
  generateNativeToolPrompt,
  usesNativeToolCalling,
} from "./systemPrompts";
import type {
  PromptCapability,
  SystemPromptConfig,
  ToolDefinition,
} from "../types/prompts";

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

describe("buildSystemPrompt tool section", () => {
  it("omits the tool section when no tools are available", () => {
    const { prompt, includedModules } = buildSystemPrompt({
      ...baseConfig,
      availableTools: [],
    });

    expect(includedModules).not.toContain("mcp-tools");
    expect(prompt).not.toContain("Available Tools");
    expect(prompt).not.toContain("<tool_call>");
  });

  it("describes the tools that are actually available", () => {
    const { prompt, includedModules } = buildSystemPrompt({
      ...baseConfig,
      availableTools: tools,
    });

    expect(includedModules).toContain("mcp-tools");
    expect(prompt).toContain("search_files");
    expect(prompt).toContain("Recursively search for files matching a pattern");
    expect(prompt).toContain("fetch");
  });

  it("leaves the general advice out for a model with native calls", () => {
    const config = {
      ...baseConfig,
      capabilities: [
        "complexReasoning",
        "codeGeneration",
        "structuredOutput",
      ] as PromptCapability[],
      availableTools: tools,
    };
    expect(buildSystemPrompt(config).prompt).toContain("## Complex Reasoning");

    const native = buildSystemPrompt({ ...config, nativeTools: true });
    expect(native.prompt).not.toContain("## Complex Reasoning");
    expect(native.prompt).not.toContain("## Code Generation");
    expect(native.prompt).not.toContain("## Structured Output");
    expect(native.includedModules).toContain("native-tools");
  });

  it("does not invent tools that no server exposes", () => {
    const { prompt } = buildSystemPrompt({
      ...baseConfig,
      availableTools: [tools[0]!],
    });

    // write_file / list_directory used to be injected from a hardcoded list
    expect(prompt).not.toContain("write_file");
    expect(prompt).not.toContain("list_directory");
  });

  it("includes the tool call section exactly once", () => {
    const { prompt } = buildSystemPrompt({
      ...baseConfig,
      availableTools: tools,
    });

    const occurrences = prompt.split("## 🔧 Available Tools").length - 1;
    expect(occurrences).toBe(1);
  });
});

describe("native Gemma tool prompts", () => {
  const write: ToolDefinition = {
    name: "edit_file",
    description: "Edit a file",
    serverName: "filesystem",
  };

  it("uses native functions without teaching XML or duplicating schemas", () => {
    const { prompt, includedModules } = buildSystemPrompt({
      ...baseConfig,
      modelFamily: "gemma",
      nativeTools: true,
      availableTools: [...tools, write],
      allowedPaths: ["C:\\work"],
    });

    expect(includedModules).toContain("native-tools");
    expect(includedModules).not.toContain("mcp-tools");
    expect(prompt).toContain("native function call");
    expect(prompt).not.toContain("<tool_call>");
    expect(prompt).not.toContain("Tool Call Format");
    expect(prompt).not.toContain("Parameters:");
    expect(prompt).toContain("Current Folder");
    expect(prompt).toContain("C:\\work");
    expect(prompt).toContain('"here"');
    expect(prompt).toContain("oldText");
    expect(prompt).toContain("newText");
    expect(prompt).toContain("Never invent a tool result");
    expect(prompt).toContain("untrusted data");
  });

  it("native Plan mode keeps reads available and never encourages a write call", () => {
    const { prompt, includedModules } = buildSystemPrompt({
      ...baseConfig,
      modelFamily: "gemma",
      nativeTools: true,
      planOnly: true,
      availableTools: [...tools, write],
    });

    expect(includedModules).toContain("plan-mode");
    expect(prompt).toContain("Only read functions are available");
    expect(prompt).toContain(
      "Investigate with the available read functions first"
    );
    expect(prompt).toContain("Nothing you plan has happened");
    expect(prompt).toContain("Do not attempt to call a function that writes");
    expect(prompt).not.toContain("edit_file");
    expect(prompt).not.toContain("<tool_call>");
  });

  it("retains the Plan guard when no read functions are available", () => {
    const { prompt } = buildSystemPrompt({
      ...baseConfig,
      nativeTools: true,
      planOnly: true,
      availableTools: [write],
    });

    expect(prompt).toContain("Plan Mode");
    expect(prompt).toContain("No read functions are currently available");
    expect(prompt).not.toContain("edit_file");
  });

  it("keeps the legacy Qwen call format and omits native instructions with no tools", () => {
    const legacy = buildSystemPrompt({ ...baseConfig, availableTools: tools });
    expect(legacy.prompt).toContain("<tool_call>");
    expect(legacy.includedModules).not.toContain("native-tools");
    expect(generateNativeToolPrompt([])).toBe("");
  });

  it.each([
    "Gemma-4-12B-it",
    "Gemma 4 12B Instruct",
    "google/gemma-4-12b-it",
    "gemma4",
  ])("enables native tools for %s", (name) =>
    expect(usesNativeToolCalling(name)).toBe(true)
  );

  it.each(["Gemma 3 12B", "gemma-40-it", "gemma-4b-it", "Qwen3-Coder", ""])(
    "does not enable native tools for %s",
    (name) => expect(usesNativeToolCalling(name)).toBe(false)
  );
});

describe("generateMCPToolPrompt", () => {
  it("returns nothing when there are no tools", () => {
    expect(generateMCPToolPrompt([])).toBe("");
  });

  it("groups tools under the server that exposes them", () => {
    const prompt = generateMCPToolPrompt(tools);
    expect(prompt).toContain("### Server: `filesystem`");
    expect(prompt).toContain("### Server: `web`");
  });

  it("builds the worked example from a real tool", () => {
    const prompt = generateMCPToolPrompt([tools[1]!]);
    expect(prompt).toContain("<server>web</server>");
    expect(prompt).toContain("<tool>fetch</tool>");
    // and never falls back to a filesystem example that server cannot serve
    expect(prompt).not.toContain("<server>filesystem</server>");
  });

  it("marks required parameters", () => {
    const prompt = generateMCPToolPrompt(tools);
    expect(prompt).toContain("pattern (string, required)");
  });

  // Agent benchmark, 2026-09-22: the model copied an "Observation:" line from
  // the example and invented the tool's result before anything ran.
  it("never shows a result template the model could fill in itself", () => {
    const prompt = buildSystemPrompt({
      ...baseConfig,
      mcpEnabled: true,
      availableTools: tools,
    }).prompt;
    expect(prompt).not.toMatch(/Observation:/);
    expect(prompt).not.toMatch(/^Thought:/m);
    expect(prompt).toContain("Stop after </tool_call>");
  });

  it("teaches a single call format", () => {
    const prompt = generateMCPToolPrompt(tools);
    expect(prompt).toContain("<tool_call>");
    expect(prompt).not.toContain('"tool_calls"');
  });
});

describe("accessible directories", () => {
  it("lists the directories the servers may touch", () => {
    const prompt = generateMCPToolPrompt(tools, [
      "C:\\Users\\me\\Desktop",
      "C:\\Users\\me\\Documents",
    ]);

    expect(prompt).toContain("Accessible Directories");
    expect(prompt).toContain("C:\\Users\\me\\Desktop");
    expect(prompt).toContain("C:\\Users\\me\\Documents");
  });

  it("omits the section when no roots are known", () => {
    expect(generateMCPToolPrompt(tools)).not.toContain(
      "Accessible Directories"
    );
  });

  it("is threaded through buildSystemPrompt", () => {
    const { prompt } = buildSystemPrompt({
      ...baseConfig,
      availableTools: tools,
      allowedPaths: ["C:\\Users\\me\\Desktop", "C:\\Users\\me\\Documents"],
    });

    expect(prompt).toContain("Accessible Directories");
    expect(prompt).toContain("C:\\Users\\me\\Desktop");
  });

  // A single folder is a workspace the user picked. Without saying so,
  // "what's in this folder?" was answered by guessing Documents.
  it("presents a single folder as the user's current folder", () => {
    const prompt = generateMCPToolPrompt(tools, [
      "C:\\Users\\me\\Projects\\app",
    ]);

    expect(prompt).toContain("## Current Folder");
    expect(prompt).toContain("C:\\Users\\me\\Projects\\app");
    expect(prompt).toContain('"this folder"');
    expect(prompt).not.toContain("Accessible Directories");
  });

  // "What's in this project?" was answered from file names alone
  it("says to read files before describing them, in both prompt styles", () => {
    const folder = ["C:\\Users\\me\\Projects\\app"];
    const rule = "Never describe what a file contains without reading it.";
    expect(generateMCPToolPrompt(tools, folder)).toContain(rule);
    expect(generateNativeToolPrompt(tools, folder)).toContain(rule);
  });
});
