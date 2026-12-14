import { describe, expect, it } from "vitest";
import {
  cutOffToolCall,
  extractToolCalls,
  stripToolCallMarkup,
  unreadableToolCall,
} from "./toolCallParsing";

describe("Bonsai 27B call shapes (2026-10-28)", () => {
  it("puts a newText written beside edits back into the one edit", () => {
    const [call] = extractToolCalls(
      '<tool_call>\n<server>filesystem</server>\n<tool>edit_file</tool>\n<arguments>{"path":"/p/a.md","edits":[{"oldText":"## Resources"}],"newText":"## Resources\\n- 211"}</arguments>\n</tool_call>'
    );
    expect(call?.arguments).toEqual({
      path: "/p/a.md",
      edits: [{ oldText: "## Resources", newText: "## Resources\n- 211" }],
    });
  });

  it("reads </tool> after the arguments as the end of the call", () => {
    const text =
      '<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"/p/a.md"}</arguments>\n</tool>';
    expect(extractToolCalls(text)).toMatchObject([
      { tool: "read_text_file", arguments: { path: "/p/a.md" } },
    ]);
    expect(cutOffToolCall(text)).toBeNull();
  });
});

describe("Qwen3-Coder call format (Bonsai 2 27B, 2026-10-29)", () => {
  it("reads a search, a whole-file write and an edit", () => {
    const text = [
      "<tool_call>\n<function=web_search>\n<parameter=query>\nNOAA weather radio price 2026\n</parameter>\n</function>\n</tool_call>",
      "<tool_call>\n<function=write_file>\n<parameter=path>\n/p/Prices.md\n</parameter>\n<parameter=content>\n# Prices\n\n- Radio: $40\n</parameter>\n</function>\n</tool_call>",
      '<tool_call>\n<function=edit_file>\n<parameter=path>\n/p/a.md\n</parameter>\n<parameter=edits>\n[{"oldText":"a","newText":"b"}]\n</parameter>\n</function>\n</tool_call>',
    ].join("\n");
    expect(extractToolCalls(text)).toMatchObject([
      {
        tool: "web_search",
        arguments: { query: "NOAA weather radio price 2026" },
      },
      {
        tool: "write_file",
        arguments: {
          path: "/p/Prices.md",
          content: "# Prices\n\n- Radio: $40",
        },
      },
      {
        tool: "edit_file",
        arguments: { path: "/p/a.md", edits: [{ oldText: "a", newText: "b" }] },
      },
    ]);
  });

  it("sends a garbled call back as unreadable instead of taking it for the answer", () => {
    const garbled =
      "<tool_call>\n<web>\n<parameter=web_search</parameter>\n<parameter=query>\nNOAA weather radio price 2026 buy</parameter>\n</function>\n</tool_call>";
    expect(extractToolCalls(garbled)).toEqual([]);
    expect(unreadableToolCall(garbled)?.argumentsError).toContain(
      "The tool call could not be read"
    );
  });
});

// A hosted deepseek-v4.1-flash-1017 session (Windows, 2026-10-29) wrote four
// call shapes other than SHIELD's. Each was either run as the wrong tool,
// silently dropped (its whole JSON body shown to the user as text), or sent
// back as unreadable while its arguments were thrown away.
describe("deepseek-v4.1-flash call shapes (2026-10-29)", () => {
  it("reads the tool from an attribute on the opener, with no <tool> element", () => {
    const text =
      '<tool_call name="write_file">\n<arguments>{"path":"C:\\\\p\\\\LEADS.md","content":"# Leads\\n\\n- a"}</arguments>\n</tool_call>';
    const calls = extractToolCalls(text);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      serverName: "filesystem",
      tool: "write_file",
    });
    expect(calls[0]?.arguments.content).toBe("# Leads\n\n- a");
    // And nothing of it is left on screen
    expect(stripToolCallMarkup(`Writing it.\n${text}`)).toBe("Writing it.");
  });

  it("maps an attribute name onto its own server, e.g. run_command", () => {
    const [call] = extractToolCalls(
      '<tool_call name="run_command">\n<arguments>{"command":"ls"}</arguments>\n</tool_call>'
    );
    expect(call).toMatchObject({ serverName: "terminal", tool: "run_command" });
  });

  it("reads </arguments> written where </tool> belongs", () => {
    const text =
      '<tool_call>\n<server>terminal</server>\n<tool>run_command</arguments>\n<arguments>{"command":"ls"}</arguments>\n</tool_call>';
    const calls = extractToolCalls(text);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.arguments).toEqual({ command: "ls" });
  });

  it("reads </tool_call> written where </tool> belongs", () => {
    const text =
      '<tool_call>\n<server>terminal</server>\n<tool>run_command</tool_call>\n<arguments>{"command":"ls"}</arguments>\n</tool_call>';
    const calls = extractToolCalls(text);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.arguments).toEqual({ command: "ls" });
  });

  it("reads a call whose <tool> tags were left out entirely", () => {
    const text =
      '<tool_call>\n<server>terminal</server>\n<run_command</tool_call>\n<arguments>{"command":"ls"}</arguments>\n</tool_call>';
    const [call] = extractToolCalls(text);
    expect(call).toMatchObject({ serverName: "terminal", tool: "run_command" });
    expect(call?.arguments).toEqual({ command: "ls" });
  });

  it("still answers a bare name with no arguments back as unreadable", () => {
    const text =
      "<tool_call>\n<server>terminal</server>\n<run_command</tool_call>\n</tool_call>";
    expect(extractToolCalls(text)).toEqual([]);
    expect(unreadableToolCall(text)?.argumentsError).toContain("no <tool>");
  });

  it("does not show the extra closer some replies end every call with", () => {
    const text =
      'Now.\n\n<tool_call>\n<server>filesystem</server>\n<tool>read_file</tool>\n<arguments>{"path":"/a"}</arguments>\n</tool_call>\n</tool_call>';
    expect(stripToolCallMarkup(text)).toBe("Now.");
  });

  it("reads two calls of different wrongly-closed shapes in one reply", () => {
    const text = [
      "Retrying.",
      '<tool_call>\n<server>terminal</server>\n<tool>run_command</tool_call>\n<arguments>{"command":"a"}</arguments>\n</tool_call>',
      '<tool_call>\n<server>terminal</server>\n<run_command</tool_call>\n<arguments>{"command":"b"}</arguments>\n</tool_call>\n</tool_call>',
    ].join("\n");
    const calls = extractToolCalls(text);
    expect(calls.map((c) => c.arguments.command)).toEqual(["a", "b"]);
    expect(stripToolCallMarkup(text)).toBe("Retrying.");
  });
});

describe("a function tag holding JSON instead of parameters", () => {
  it("reads the JSON as the arguments (MiMo V2.6 9B, 2026-11-13)", () => {
    const calls = extractToolCalls(
      '<tool_call><function=read_text_file>{"path": "/p/Preparedness_Checklists.md"}</function></tool_call>',
      { enableXmlToolCalls: true }
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      tool: "read_text_file",
      arguments: { path: "/p/Preparedness_Checklists.md" },
    });
  });
});

describe("a function-tag call with JSON that stops partway", () => {
  it("counts as cut off, so the model is told (MiMo V2.6 9B, 2026-11-13)", () => {
    const text =
      'I\'ll write it.<tool_call><function=write_file>{"path": "/p/k.md", "content": "# Kit\\n- [ ] 1 box of gloves (nitrile,\n\n*SHIELD stopped this reply: the model kept repeating itself.*';
    const cut = cutOffToolCall(text);
    expect(cut?.tool).toBe("write_file");
    expect(cut?.argumentsError).toBeTruthy();
  });
});
