import { describe, expect, it } from "vitest";
import { LOOP_NOTE } from "../utils/loopGuard";
import {
  closeFinishedCall,
  cutOffToolCall,
  extractToolCalls,
  stripToolCallMarkup,
  streamingToolCallPreview,
} from "./toolCallParsing";

describe("streamingToolCallPreview", () => {
  // The Team panel once read "Reading tool> <arguments>{…" (2026-10-24)
  it("names the call's path, but never a value holding markup", () => {
    const head =
      "<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>";
    expect(
      streamingToolCallPreview(`${head}{"path":"/p/calc.py"`).pendingTarget
    ).toBe("/p/calc.py");
    expect(
      streamingToolCallPreview(`${head}{"path":"/p/</tool> <arguments>{x"`)
        .pendingTarget
    ).toBeUndefined();
  });

  it("holds back a call that is still being written", () => {
    const partial =
      "Let me look.\n\n<tool_call>\n<server>filesystem</server>\n<tool>list_dir";
    const { text, pendingTool } = streamingToolCallPreview(partial);
    expect(text).toBe("Let me look.");
    expect(pendingTool).toBe("");
  });

  it("names the tool once it has been written", () => {
    const partial =
      'Checking.\n<server>filesystem</server>\n<tool>list_directory</tool>\n<arguments>{"pa';
    const { text, pendingTool } = streamingToolCallPreview(partial);
    expect(text).toBe("Checking.");
    expect(pendingTool).toBe("list_directory");
  });

  it("hides a tag that is only half typed", () => {
    const { text, pendingTool } = streamingToolCallPreview(
      "One moment <tool_ca"
    );
    expect(text).toBe("One moment");
    expect(pendingTool).toBeNull();
  });

  it("shows text after a finished call normally", () => {
    const done =
      "<tool_call>\n<tool>read_file</tool>\n<arguments>{}</arguments>\n</tool_call>\nThe file says hi.";
    const { text, pendingTool } = streamingToolCallPreview(done);
    expect(text).toBe("The file says hi.");
    expect(pendingTool).toBeNull();
  });

  it("leaves ordinary text alone", () => {
    const { text, pendingTool } = streamingToolCallPreview("Use x < 3 here");
    expect(text).toBe("Use x < 3 here");
    expect(pendingTool).toBeNull();
  });
});

describe("stripToolCallMarkup", () => {
  it("removes a tagless call body and its empty fence", () => {
    const raw =
      'Reading it now.\n```markdown\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"C:/a.md"}</arguments>\n```';
    expect(stripToolCallMarkup(raw)).toBe("Reading it now.");
  });

  it("hides DeepSeek closers left without their DSML marker", () => {
    const raw =
      'Let me look at what exists. <tool_call> <server>filesystem</server> <tool>search_files</tool> <arguments>{"path": "/p", "pattern": "*"}</arguments> </tool_call> </invoke> </tool_call>';
    expect(stripToolCallMarkup(raw)).toBe("Let me look at what exists.");
  });
});

describe("cutOffToolCall", () => {
  const nativeEnvelope =
    '```json\n{"tool_calls":[{"id":"native-123","type":"function","function":{"name":"filesystem.read_text_file","arguments":"{\\"path\\":\\"C:/config.json\\"}"}}]}\n```';

  it("does not add a phantom cutoff call for a complete native JSON envelope", () => {
    expect(extractToolCalls(nativeEnvelope)).toHaveLength(1);
    expect(cutOffToolCall(nativeEnvelope)).toBeNull();
    expect(
      streamingToolCallPreview(`${nativeEnvelope}\nThe file is ready.`)
    ).toEqual({
      text: "The file is ready.",
      pendingTool: null,
    });
  });

  it("says a call stopped for looping was repeating, not too long", () => {
    const looping = `<tool_call>\n<server>filesystem</server>\n<tool>write_file</tool>\n<arguments>{"path":"/p/list.md","content":"# List\\n${"- [ ] Trash bags\\n".repeat(30)}${LOOP_NOTE}`;
    const call = cutOffToolCall(looping);
    expect(call?.tool).toBe("write_file");
    expect(call?.argumentsError).toContain("The tool call was cut off");
    expect(call?.argumentsError).toContain("repeating the same lines");
    expect(call?.argumentsError).not.toContain("length limit");
  });

  it("still detects truncated JSON after a complete native envelope", () => {
    const partial =
      '```json\n{"tool_calls":[{"function":{"name":"filesystem.write_file","arguments":{"path":"C:/out.txt","content":"unfinished';
    for (const content of [partial, `${nativeEnvelope}\n${partial}`]) {
      expect(cutOffToolCall(content)).toMatchObject({
        tool: "write_file",
        argumentsError: expect.stringContaining("The tool call was cut off"),
      });
    }
  });

  it("still detects partial XML after a complete native envelope", () => {
    const partial =
      '<tool_call><tool>edit_file</tool><arguments>{"path":"C:/config.json","edits":[';
    expect(cutOffToolCall(`${nativeEnvelope}\n${partial}`)).toMatchObject({
      tool: "edit_file",
      argumentsError: expect.stringContaining("The tool call was cut off"),
    });
  });

  it("does not borrow arguments from a completed call for a later unfinished tag", () => {
    expect(
      cutOffToolCall(`${nativeEnvelope}\n<tool_call><tool>write_file</tool>`)
    ).toBeNull();
  });

  it("leaves malformed arguments to the existing complete-call error handling", () => {
    const raw =
      '```json\n{"tool_calls":[{"function":{"name":"filesystem.read_file","arguments":"bad JSON"}}]}\n```';
    expect(extractToolCalls(raw)[0]?.argumentsError).toBeDefined();
    expect(cutOffToolCall(raw)).toBeNull();
  });

  it("stands in for a call the reply ended inside (token limit, 2026-09-24)", () => {
    const raw = `Now let's enhance our app.js file:

<tool_call>
<server>filesystem</server>
<tool>edit_file</tool>
<arguments>{"path":"app.js","edits":[{"oldText":"class WebSearcher {\n    constructor() {`;

    expect(extractToolCalls(raw)).toHaveLength(0);
    const call = cutOffToolCall(raw);
    expect(call?.tool).toBe("edit_file");
    expect(call?.argumentsError).toMatch(/^The tool call was cut off/);
  });

  it("ignores a reply whose calls are all complete", () => {
    const raw = `<tool_call>
<tool>list_directory</tool>
<arguments>{"path":"."}</arguments>
</tool_call>
Done.`;
    expect(cutOffToolCall(raw)).toBeNull();
  });

  it("ignores prose that mentions a tag", () => {
    expect(
      cutOffToolCall("Use the <tool> element to name the tool.")
    ).toBeNull();
  });
});

describe("a reply that stops inside or just after the closing tags", () => {
  const start =
    '<tool_call>\n<server>plan</server>\n<tool>update_plan</tool>\n<arguments>{"plan":[{"step":"Create folders","status":"in_progress"}]}</arguments>';

  it.each(["", "\n</tool", "\n</tool_call", "\n<"])(
    "is closed and runs when it ends with %j (Experiential, 2026-11-16)",
    (tail) => {
      const text = closeFinishedCall(start + tail);
      expect(cutOffToolCall(text)).toBeNull();
      const calls = extractToolCalls(text, { enableXmlToolCalls: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ tool: "update_plan" });
    }
  );

  it("leaves a finished call alone", () => {
    const text = `${start}\n</tool_call>`;
    expect(closeFinishedCall(text)).toBe(text);
  });

  it("still counts as cut off when the arguments stop partway", () => {
    const text =
      '<tool_call>\n<server>plan</server>\n<tool>update_plan</tool>\n<arguments>{"plan":[{"step":"Crea';
    expect(closeFinishedCall(text)).toBe(text);
    expect(cutOffToolCall(text)).not.toBeNull();
  });
});

describe("a reply that stops right after its call's arguments", () => {
  const start =
    "I'll write it.\n\n<tool_call>\n<server>filesystem</server>\n<tool>write_file</tool>\n<arguments>";
  const whole =
    '{"content": "# Kit\\n- [ ] Water", "path": "/p/72_Hour_Kit.md"}';

  it("is closed and runs (Ornith 1.5 9B, 2026-11-13)", () => {
    const text = closeFinishedCall(start + whole);
    expect(cutOffToolCall(text)).toBeNull();
    const calls = extractToolCalls(text, { enableXmlToolCalls: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      tool: "write_file",
      arguments: { path: "/p/72_Hour_Kit.md", content: "# Kit\n- [ ] Water" },
    });
  });

  it("still counts as cut off when the JSON stops partway", () => {
    const text = start + '{"content": "# Kit\\n- [ ] Wat';
    expect(closeFinishedCall(text)).toBe(text);
    expect(cutOffToolCall(text)?.argumentsError).toMatch(/length limit/);
  });

  it("leaves closed calls and plain replies alone", () => {
    const closed = start + whole + "</arguments>\n</tool_call>";
    expect(closeFinishedCall(closed)).toBe(closed);
    expect(closeFinishedCall("All done.")).toBe("All done.");
  });
});
