import { describe, expect, it } from "vitest";
import {
  extractToolCalls,
  fitToBudget,
  formatToolResult,
} from "./mcpToolHandler";
import { repairToolCallMarkup } from "./toolCallParsing";

describe("tool calls with a missing opening tag", () => {
  const body = `<server>filesystem</server>
<tool>read_file</tool>
<arguments>{"path":"C:/a.txt"}</arguments>`;

  it("still extracts the call", () => {
    // Observed with Qwen3 Coder after a few turns: body and closer, no opener
    const calls = extractToolCalls(
      `I'll read the file.\n\n${body}\n</tool_call>`
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("read_file");
    expect(calls[0]?.serverName).toBe("filesystem");
    expect(calls[0]?.arguments).toEqual({ path: "C:/a.txt" });
  });

  it("does not double count a well-formed call", () => {
    const calls = extractToolCalls(`<tool_call>\n${body}\n</tool_call>`);
    expect(calls).toHaveLength(1);
  });

  it("handles one repaired and one well-formed call together", () => {
    const content = `First:
${body}
</tool_call>
Second:
<tool_call>
<server>filesystem</server>
<tool>list_directory</tool>
<arguments>{"path":"C:/"}</arguments>
</tool_call>`;

    const calls = extractToolCalls(content);
    expect(calls.map((c) => c.tool)).toEqual(["read_file", "list_directory"]);
  });

  it("keeps the prose that precedes the call", () => {
    expect(
      repairToolCallMarkup(`Let me check.\n${body}\n</tool_call>`)
    ).toContain("Let me check.");
  });

  it("drops a stray closing tag with no body", () => {
    const repaired = repairToolCallMarkup("Nothing to do here.</tool_call>");
    expect(repaired).toBe("Nothing to do here.");
  });

  it("leaves content with no tool markup alone", () => {
    const content = "The file says hello.";
    expect(repairToolCallMarkup(content)).toBe(content);
  });
});

describe("tool calls using <name> and nested XML arguments", () => {
  it("extracts the format Qwen3 Coder emits", () => {
    // Observed in the wild - no <server>, <name> instead of <tool>, and
    // arguments as nested elements rather than JSON
    const content = `<tool_call>
<name>list_directory</name>
<arguments>
<path>C:\\Users\\me\\Desktop</path>
</arguments>
</tool_call>`;

    const calls = extractToolCalls(content);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("list_directory");
    expect(calls[0]?.serverName).toBe("filesystem");
    expect(calls[0]?.arguments).toEqual({ path: "C:\\Users\\me\\Desktop" });
  });

  it("splits a dotted name into server and tool", () => {
    const content = `<tool_call>
<name>filesystem.read_file</name>
<arguments><path>C:/a.txt</path></arguments>
</tool_call>`;

    const calls = extractToolCalls(content);
    expect(calls[0]?.serverName).toBe("filesystem");
    expect(calls[0]?.tool).toBe("read_file");
  });

  it("still accepts JSON arguments alongside <name>", () => {
    const content = `<tool_call>
<name>read_file</name>
<arguments>{"path":"C:/a.txt"}</arguments>
</tool_call>`;

    expect(extractToolCalls(content)[0]?.arguments).toEqual({
      path: "C:/a.txt",
    });
  });

  it("handles several nested argument elements", () => {
    const content = `<tool_call>
<name>write_file</name>
<arguments>
<path>C:/a.txt</path>
<content>hello there</content>
</arguments>
</tool_call>`;

    expect(extractToolCalls(content)[0]?.arguments).toEqual({
      path: "C:/a.txt",
      content: "hello there",
    });
  });

  it("does not regress the server/tool format", () => {
    const content = `<tool_call>
<server>filesystem</server>
<tool>read_file</tool>
<arguments>{"path":"C:/a.txt"}</arguments>
</tool_call>`;

    const calls = extractToolCalls(content);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.serverName).toBe("filesystem");
    expect(calls[0]?.tool).toBe("read_file");
  });

  it("prefers an explicit <server> over the name's default", () => {
    const content = `<tool_call>
<server>web</server>
<name>fetch</name>
<arguments><url>https://example.com</url></arguments>
</tool_call>`;

    const calls = extractToolCalls(content);
    expect(calls[0]?.serverName).toBe("web");
    expect(calls[0]?.tool).toBe("fetch");
  });
});

// Seen in the app, 2026-09-22: a 33,846-character index.html (~9k tokens)
// did not fit Qwen3-Coder's 8k window; the model lost the read and looped.
describe("fitToBudget", () => {
  it("leaves results that fit alone", () => {
    expect(fitToBudget("short", 100)).toBe("short");
    expect(fitToBudget("no budget given")).toBe("no budget given");
  });

  it("keeps the start and says what was cut and how to see more", () => {
    const html = "x".repeat(33846);
    const out = fitToBudget(html, 8601);
    expect(out.startsWith("x".repeat(8601))).toBe(true);
    expect(out).toContain("first 8,601 of 33,846 characters");
    expect(out).toContain("head");
    expect(out.length).toBeLessThan(9000);
  });

  it("names the tail read that shows the lines left out", () => {
    const file = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join(
      "\n"
    );
    const out = fitToBudget(file, 400);
    expect(out.startsWith("line 1\n")).toBe(true);
    const lastShown = Number(out.split("\n\n[")[0]!.split("line ").at(-1));
    const hidden = Number(out.match(/the last (\d+) lines/)?.[1]);
    expect(lastShown + hidden).toBe(100);
    expect(out).toContain(`"tail": ${hidden}`);
  });

  it("is applied inside the tool result envelope", () => {
    const out = formatToolResult(
      { serverName: "filesystem", tool: "read_text_file", arguments: {} },
      {
        success: true,
        data: { content: [{ type: "text", text: "Q".repeat(5000) }] },
      },
      1000
    );
    expect(out).toContain("[Truncated:");
    expect(out.match(/Q/g)?.length).toBe(1000);
  });
});
