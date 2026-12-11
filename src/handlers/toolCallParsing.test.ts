import { describe, expect, it } from "vitest";
import { LOOP_NOTE } from "../utils/loopGuard";
import {
  closeFinishedCall,
  cutOffToolCall,
  closeOpenBrackets,
  dropTrailingClosers,
  escapeStrayQuotes,
  extractToolCalls,
  repairJsonStrings,
  stripToolCallMarkup,
  streamingToolCallPreview,
  unescapeClosingQuote,
  unescapeKeyQuotes,
  unreadableToolCall,
  UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE,
} from "./toolCallParsing";

describe("unsupported Gemma 4 native tool calls", () => {
  const nativeCall =
    '<|tool_call>call:read_file{path:<|"|>C:/a.txt<|"|>}<tool_call|>';
  const xmlCall =
    '<tool_call><server>filesystem</server><tool>write_file</tool><arguments>{"path":"C:/a.txt","content":"changed"}</arguments></tool_call>';

  it("does not execute a mixed native and XML reply", () => {
    expect(extractToolCalls(`${xmlCall}\n${nativeCall}`)).toEqual([]);
    expect(cutOffToolCall(`${xmlCall}\n${nativeCall}`)).toBeNull();
  });

  it("shows a clear error instead of native markers while streaming or saved", () => {
    expect(streamingToolCallPreview(`Checking. ${nativeCall}`).text).toBe(
      UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE
    );
    expect(streamingToolCallPreview("<|tool_call>call:").text).toBe(
      UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE
    );
    expect(stripToolCallMarkup(nativeCall)).toBe(
      UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE
    );
    expect(streamingToolCallPreview("Checking. <|tool_ca").text).toBe(
      "Checking."
    );
  });
});

/**
 * Regression cases captured from Qwen3-Coder-30B running locally. Each one
 * previously extracted zero tool calls and silently did nothing.
 */
describe("formats observed from real model output", () => {
  it("name plus nested arguments (plan mode, 2026-09-21)", () => {
    const raw = `<tool_call>
<name>list_directory</name>
<arguments>
<path>C:\\Users\\imend\\Desktop</path>
</arguments>
</tool_call>`;

    const calls = extractToolCalls(raw);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("list_directory");
  });

  it("body and closing tag with no opener (read-only mode, 2026-09-21)", () => {
    const raw = `I'll read the file.

<server>filesystem</server>
<tool>read_file</tool>
<arguments>{"path":"C:\\Users\\imend\\Desktop\\test.txt"}</arguments>
</tool_call>`;

    const calls = extractToolCalls(raw);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("read_file");
  });

  it("JSON arguments whose content is HTML (write_file, 2026-09-24)", () => {
    const raw = `<tool_call>
<server>filesystem</server>
<tool>write_file</tool>
<arguments>{"path":"C:\\\\p\\\\index.html","content":"<!DOCTYPE html>\\n<html>\\n<head>\\n<title>T</title>\\n</head>\\n<body>\\n<h1>Hi</h1>\\n</body>\\n</html>"}</arguments>
</tool_call>`;

    const calls = extractToolCalls(raw);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.argumentsError).toBeUndefined();
    expect(calls[0]?.arguments.path).toBe("C:\\p\\index.html");
    expect(calls[0]?.arguments.content).toContain("<h1>Hi</h1>");
  });

  it("every captured format yields exactly one call", () => {
    const formats = [
      `<tool_call>\n<server>filesystem</server>\n<tool>read_file</tool>\n<arguments>{"path":"C:/a.txt"}</arguments>\n</tool_call>`,
      `<tool_call>\n<name>read_file</name>\n<arguments>\n<path>C:/a.txt</path>\n</arguments>\n</tool_call>`,
      `<server>filesystem</server>\n<tool>read_file</tool>\n<arguments>{"path":"C:/a.txt"}</arguments>\n</tool_call>`,
      '```json\n{"tool_calls":[{"function":{"name":"filesystem.read_file","arguments":{"path":"C:/a.txt"}}}]}\n```',
    ];

    for (const format of formats) {
      const calls = extractToolCalls(format);
      expect(calls.length, `format failed to parse:\n${format}`).toBe(1);
      expect(calls[0]?.tool).toBe("read_file");
    }
  });
});

/**
 * Captured by the agent benchmark (Qwen2.5-7B, edit-file task, 2026-09-22).
 * Multi-line values arrive with raw line breaks inside JSON strings. These
 * used to parse to `{}` and the call still ran, so the tool reported a
 * missing path and the model never learned what was wrong.
 */
describe("arguments that are not strict JSON", () => {
  it("repairs raw line breaks inside JSON strings", () => {
    const raw = String.raw`<tool_call>
<server>filesystem</server>
<tool>edit_file</tool>
<arguments>{"path": "C:\\tmp\\settings.ini", "edits": [{"oldText": "[ui]
theme=light", "newText": "[ui]
theme=dark"}]}</arguments>
</tool_call>`;

    const [call] = extractToolCalls(raw);
    expect(call?.argumentsError).toBeUndefined();
    expect(call?.arguments).toMatchObject({
      edits: [{ oldText: "[ui]\ntheme=light", newText: "[ui]\ntheme=dark" }],
    });
  });

  it("repairs single backslashes in Windows paths", () => {
    // \n or \t after a backslash is a legal JSON escape and stays ambiguous;
    // this covers the unambiguous case (\U, \D) that used to fail outright.
    const raw = String.raw`<tool_call>
<server>filesystem</server>
<tool>read_file</tool>
<arguments>{"path": "C:\Users\Test\Documents\data.md"}</arguments>
</tool_call>`;

    const [call] = extractToolCalls(raw);
    expect(call?.argumentsError).toBeUndefined();
    expect(String(call?.arguments.path)).toMatch(
      /Users.Test.Documents.data\.md$/
    );
  });

  it("repairs line breaks in OpenAI-style JSON blocks", () => {
    const raw =
      '```json\n{"tool_calls":[{"function":{"name":"filesystem.write_file","arguments":{"path":"C:/a.txt","content":"line one\nline two"}}}]}\n```';

    const [call] = extractToolCalls(raw);
    expect(call?.arguments.content).toBe("line one\nline two");
  });

  it("accepts arguments with no closing tag", () => {
    // Verbatim from Qwen2.5-7B: the JSON runs straight into </tool_call>.
    const raw = String.raw`<tool_call>
<server>filesystem</server>
<tool>edit_file</tool>
<arguments>{"path":"C:\\tmp\\settings.ini","edits":[{"oldText":"theme=light","newText":"theme=dark"}],"dryRun":false}
</tool_call>`;

    const [call] = extractToolCalls(raw);
    expect(call?.argumentsError).toBeUndefined();
    expect(call?.arguments).toMatchObject({
      edits: [{ oldText: "theme=light", newText: "theme=dark" }],
    });
  });

  it("flags unrecoverable arguments instead of returning an empty object", () => {
    const raw = `<tool_call>
<server>filesystem</server>
<tool>read_file</tool>
<arguments>{"path": "C:/a.txt",</arguments>
</tool_call>`;

    const [call] = extractToolCalls(raw);
    expect(call?.tool).toBe("read_file");
    expect(call?.argumentsError).toMatch(/not valid JSON/);
  });

  it("does not flag tools called with no arguments", () => {
    const raw = `<tool_call>
<server>filesystem</server>
<tool>list_allowed_directories</tool>
<arguments>{}</arguments>
</tool_call>`;

    const [call] = extractToolCalls(raw);
    expect(call?.argumentsError).toBeUndefined();
  });
});

describe("call bodies with no tool_call tags", () => {
  it("accepts a bare body inside a markdown fence (Qwen2.5, 2026-09-22)", () => {
    const raw =
      String.raw`Let's proceed by reading the content of the markdown file.
` +
      "```markdown\n" +
      String.raw`<server>filesystem</server>
<tool>read_text_file</tool>
<arguments>{"path":"C:\\notes\\meeting.md"}</arguments>
` +
      "```";

    const calls = extractToolCalls(raw);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("read_text_file");
    expect(calls[0]?.arguments.path).toContain("meeting.md");
  });

  it("leaves prose that only mentions a tag alone", () => {
    const raw =
      "Use the <tool> element to name the tool; no call is being made here.";
    expect(extractToolCalls(raw)).toEqual([]);
  });
});

/**
 * Captured by the agent benchmark (Qwen3-Coder-30B, read-file task,
 * 2026-09-22). The model quoted the file it had read; the parser ran a tool
 * called "orchid" three times and the model apologised for calling it.
 */
describe("JSON that is data, not a tool call", () => {
  it("ignores quoted JSON that merely has a name field", () => {
    const reply =
      'The file contains:\n\n```json\n{\n  "name": "orchid",\n  "port": 48213,\n  "debug": false\n}\n```\n\nThe configured port is **48213**.';
    expect(extractToolCalls(reply)).toEqual([]);
  });

  it("ignores a quoted package.json", () => {
    const reply =
      '```json\n{"name": "shield2.0", "version": "0.1.5", "scripts": {"dev": "vite"}}\n```';
    expect(extractToolCalls(reply)).toEqual([]);
  });

  it("ignores arrays of records with names", () => {
    const reply = '```json\n[{"name": "Ana"}, {"name": "Raj"}]\n```';
    expect(extractToolCalls(reply)).toEqual([]);
  });

  it("still accepts bare name + arguments calls", () => {
    const reply =
      '```json\n{"name": "filesystem.read_file", "arguments": {"path": "C:/a.txt"}}\n```';
    expect(extractToolCalls(reply)[0]?.tool).toBe("read_file");
  });

  it("still accepts argument-less calls inside tool_calls", () => {
    const reply =
      '```json\n{"tool_calls": [{"name": "filesystem.list_allowed_directories"}]}\n```';
    expect(extractToolCalls(reply)[0]?.tool).toBe("list_allowed_directories");
  });
});

describe("repairJsonStrings", () => {
  it("leaves valid JSON unchanged", () => {
    const valid = String.raw`{"a":"x\ny","b":[1,2],"c":"C:\\dir","d":"\u00e9"}`;
    expect(repairJsonStrings(valid)).toBe(valid);
  });

  it("does not touch whitespace outside strings", () => {
    expect(JSON.parse(repairJsonStrings('{\n  "a": "b\nc"\n}'))).toEqual({
      a: "b\nc",
    });
  });
});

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

describe("unescaped quotes inside string values", () => {
  it("recovers HTML quotes in a JS template literal (write_file, 2026-09-24)", () => {
    const raw = `<tool_call>
<server>filesystem</server>
<tool>write_file</tool>
<arguments>{"path":"app.js","content":"el.innerHTML = \`\n  <img src="\${item.url}" alt="\${item.title}">\n\`;\nf(\\"a\\", \\"b\\");"}</arguments>
</tool_call>`;

    const [call] = extractToolCalls(raw);
    expect(call?.argumentsError).toBeUndefined();
    expect(call?.arguments.path).toBe("app.js");
    expect(call?.arguments.content).toContain(
      '<img src="${item.url}" alt="${item.title}">'
    );
  });

  it("keeps quotes that look like a second argument as text", () => {
    expect(escapeStrayQuotes('{"c":"f("a", "b")"}')).toBe(
      '{"c":"f(\\"a\\", \\"b\\")"}'
    );
  });

  it("leaves real closing quotes alone", () => {
    const json = '{"a":"x","b":["p","q"],"c":1}';
    expect(escapeStrayQuotes(json)).toBe(json);
  });
});

describe("edit_file key aliases", () => {
  const edit = (edits: string) =>
    extractToolCalls(`<tool_call>
<server>filesystem</server>
<tool>edit_file</tool>
<arguments>{"path":"a.css","edits":${edits}}</arguments>
</tool_call>`)[0]?.arguments.edits;

  it("maps replace/with (Qwen3-Coder, 2026-09-24)", () => {
    expect(edit('[{"replace":"a","with":"b"}]')).toEqual([
      { oldText: "a", newText: "b" },
    ]);
  });

  it("maps search/replace, where replace is the new text", () => {
    expect(edit('[{"search":"a","replace":"b"}]')).toEqual([
      { oldText: "a", newText: "b" },
    ]);
  });

  it("leaves correct edits alone", () => {
    expect(edit('[{"oldText":"a","newText":"b"}]')).toEqual([
      { oldText: "a", newText: "b" },
    ]);
  });
});

describe("stray closing brackets after the arguments", () => {
  it("accepts a valid object with one extra brace (write_file, 2026-09-24)", () => {
    const raw = `<tool_call>
<server>filesystem</server>
<tool>write_file</tool>
<arguments>{"path":"setup.sh","content":"echo \\"hi\\"\n"}
}</arguments>
</tool_call>`;
    const [call] = extractToolCalls(raw);
    expect(call?.argumentsError).toBeUndefined();
    expect(call?.arguments.path).toBe("setup.sh");
  });

  it("does not drop real content after the object", () => {
    expect(dropTrailingClosers('{"a":1} trailing')).toBeNull();
    expect(dropTrailingClosers('{"a":1}}]')).toBe('{"a":1}');
  });
});

describe("closeOpenBrackets", () => {
  it("closes an object that never closed before the array's ]", () => {
    expect(closeOpenBrackets('{"edits":[{"oldText":"a","newText":"b"]}')).toBe(
      '{"edits":[{"oldText":"a","newText":"b"}]}'
    );
    expect(JSON.parse(closeOpenBrackets('{"a":[1,2}')!)).toEqual({ a: [1, 2] });
  });

  it("closes what is still open at the end", () => {
    expect(closeOpenBrackets('{"a":[{"b":1')).toBe('{"a":[{"b":1}]}');
  });

  it("does not touch brackets inside strings", () => {
    const text = '{"content":"for x in [1,2]: { print(x) ]"}';
    expect(closeOpenBrackets(text)).toBe(text);
  });

  it("gives up on what it cannot mend: extra closers and an open string", () => {
    expect(closeOpenBrackets('{"a":1}}')).toBeNull();
    expect(closeOpenBrackets('{"a":"never closed')).toBeNull();
  });
});

describe("a call whose edit object never closes (Bonsai 27B, 2026-10-20)", () => {
  it("runs the edit instead of reporting invalid JSON", () => {
    const content = `<tool_call>
<server>filesystem</server>
<tool>edit_file</tool>
<arguments>{"path":"/p/add.sh","edits":[{"oldText":"echo $(( $1 - $2 ))","newText":"echo $(( $1 + $2 ))"]}</arguments>
</tool_call>`;
    const [call] = extractToolCalls(content, {
      enableOpenAIToolCalls: false,
      enableXmlToolCalls: true,
    });
    expect(call?.argumentsError).toBeUndefined();
    expect(call?.arguments).toEqual({
      path: "/p/add.sh",
      edits: [
        { oldText: "echo $(( $1 - $2 ))", newText: "echo $(( $1 + $2 ))" },
      ],
    });
  });
});

describe("calls a model wrote badly (Bonsai 27B, 2026-10-21)", () => {
  const body =
    '<server>terminal</server>\n<tool>run_command</tool>\n<arguments>{"command":"python3 t.py","reason":"r"}</arguments>';

  it("runs a call that stops after </arguments> without </tool_call>", () => {
    const calls = extractToolCalls(`<tool_call>\n${body}`);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      serverName: "terminal",
      tool: "run_command",
    });
  });

  it("does not close a call cut off inside its arguments", () => {
    expect(
      extractToolCalls(
        '<tool_call>\n<tool>write_file</tool>\n<arguments>{"path":"a","content":"x'
      )
    ).toEqual([]);
  });

  it("takes the last <server> before the tool", () => {
    const calls = extractToolCalls(
      `<tool_call>\n<server>agents</server>\n${body}\n</tool_call>`
    );
    expect(calls[0]?.serverName).toBe("terminal");
  });

  it("answers a call with no tool name instead of ending the turn", () => {
    const text =
      '<tool_call>\n<server>filesystem</tool>\n<arguments>{"path":"/a/b.py"}</arguments>\n</tool_call>';
    expect(extractToolCalls(text)).toEqual([]);
    const stand = unreadableToolCall(text);
    expect(stand?.argumentsError).toContain("no <tool> element");
  });

  it("leaves readable calls and plain text alone", () => {
    expect(unreadableToolCall(`<tool_call>\n${body}\n</tool_call>`)).toBeNull();
    expect(unreadableToolCall("All done, no problems found.")).toBeNull();
  });
});

describe("a closing quote the model escaped (Bonsai 27B, 2026-10-22)", () => {
  // The exact shape that was sent eleven times: the task string ends \" and }
  const body =
    '{"role":"coder","task":"Fix calc.py.\\n\\nPlan:\\n1. Read it\\n2. Verify the change was applied correctly\\"}';

  it("reads a call whose last string ends with an escaped quote", () => {
    const calls = extractToolCalls(
      `<tool_call>\n<server>agents</server>\n<tool>delegate</tool>\n<arguments>${body}</arguments>\n</tool_call>`
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.argumentsError).toBeUndefined();
    expect(calls[0]?.arguments).toMatchObject({ role: "coder" });
    expect(String(calls[0]?.arguments.task)).toMatch(/applied correctly$/);
  });

  it("only touches an input that ends that way", () => {
    expect(unescapeClosingQuote('{"a":"b"}')).toBeNull();
    expect(unescapeClosingQuote('{"a":"say \\"hi\\" now"}')).toBeNull();
    expect(unescapeClosingQuote('{"a":"b\\"}')).toBe('{"a":"b"}');
  });
});

describe("a key written with escaped quotes (Bonsai 27B, 2026-10-21)", () => {
  // Three shapes from saved team runs: the quotes around the colon after
  // "reason" are escaped, and sometimes the closing quote too.
  const shapes = [
    '{"command":"chmod +x /tmp/p/t.sh && bash /tmp/p/t.sh","reason\\":\\"Runs the negative number test"}',
    '{"command":"bash /tmp/p/t.sh","reason\\":\\"Runs the addition test\\"}',
    '{"command":"pwd", "reason\\":\\"Check current working directory\\"}',
  ];

  it.each(shapes)("keeps command and reason apart: %s", (body) => {
    const calls = extractToolCalls(
      `<tool_call>\n<server>terminal</server>\n<tool>run_command</tool>\n<arguments>${body}</arguments>\n</tool_call>`
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.argumentsError).toBeUndefined();
    expect(Object.keys(calls[0]!.arguments).sort()).toEqual([
      "command",
      "reason",
    ]);
    expect(String(calls[0]?.arguments.command)).not.toContain("reason");
    expect(String(calls[0]?.arguments.reason)).toMatch(/^(Runs|Check) /);
  });

  it("leaves escaped JSON inside a value alone", () => {
    expect(
      unescapeKeyQuotes('{"content":"{\\"a\\":\\"b\\",\\"c\\":\\"d\\"}"}')
    ).toBeNull();
    expect(unescapeKeyQuotes('{"a":"b","reason\\":\\"x"}')).toBe(
      '{"a":"b","reason":"x"}'
    );
  });
});

describe("arguments the model ended without closing the string", () => {
  const unclosed =
    '<tool_call>\n<server>filesystem</server>\n<tool>write_file</tool>\n<arguments>{"path":"/p/list.md","content":"# List\\n\\n| A | B |\n|---|---|\\n- [ ] Water\\n</arguments>\n</tool_call>';

  it("closes the content and runs the call", () => {
    const [call] = extractToolCalls(unclosed);
    expect(call?.argumentsError).toBeUndefined();
    expect(call?.arguments.content).toBe(
      "# List\n\n| A | B |\n|---|---|\n- [ ] Water\n"
    );
  });

  it("still treats a reply cut off mid-string as cut off", () => {
    const cut = unclosed.replace("\\n</arguments>\n</tool_call>", "");
    expect(extractToolCalls(cut)).toEqual([]);
    expect(cutOffToolCall(cut)?.argumentsError).toContain(
      "The tool call was cut off"
    );
  });
});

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

describe("Qwen 3.8 calls swallowed into one value (2026-11-05)", () => {
  const P = "/home/u/prep";
  // As SHIELD writes a native call: llama-server ran the value on past
  // `.md</parameter>`, which had no line break before it
  const leaked = (value: string, more = "") =>
    "<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n" +
    `<arguments>${JSON.stringify({ path: value, ...JSON.parse(more || "{}") })}</arguments>\n</tool_call>\n`;

  it("cuts the value and recovers the calls after it", () => {
    const calls = extractToolCalls(
      leaked(
        `${P}/Preparedness_Checklists.md</parameter>\n</function>\n</tool_call>\n` +
          `<tool_call>\n<function=list_allowed_directories>\n</function>\n</tool_call>\n` +
          `<tool_call>\n<function=list_directory>\n<parameter=path>\n${P}`
      )
    );
    expect(calls.map((c) => [c.tool, c.arguments])).toEqual([
      ["read_text_file", { path: `${P}/Preparedness_Checklists.md` }],
      ["list_allowed_directories", {}],
      ["list_directory", { path: P }],
    ]);
  });

  it("drops keys read out of the run-on text", () => {
    const calls = extractToolCalls(
      leaked(
        `${P}/Preparedness_Checklists.md</parameter>\n</function>\n</tool_call>\n<tool_call>\n<function=update_plan>`,
        '{"tail":7}'
      )
    );
    expect(calls[0]!.arguments).toEqual({
      path: `${P}/Preparedness_Checklists.md`,
    });
    expect(calls.map((c) => c.tool)).toEqual(["read_text_file", "update_plan"]);
  });

  it("splits the reply the app got (IQ1_M, edit task, round 2)", () => {
    const reply =
      '<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"/home/u/prep/Preparedness_Checklists.md</parameter>\\n</function>\\n</tool_call>\\n<tool_call>\\n<function=list_allowed_directories>\\n</function>\\n</tool_call>\\n<tool_call>\\n<function=list_directory_with_sizes>\\n<parameter=path>\\n/home/u/prep</parameter>\\n</function>\\n</tool_call>\\n<tool_call>\\n<function=web_search>\\n<parameter=query>\\nPreparedness_Checklists.md Long Island NY local resources hazards hurricanes storm surge coastal flooding long power outages</parameter>\\n</function>\\n</tool_call>\\n<tool_call>\\n<function=list_directory_with_sizes>\\n<parameter=path>\\n/home/u/prep"}</arguments>\n</tool_call>\n';
    const calls = extractToolCalls(reply);
    expect(calls.map((c) => [c.tool, c.arguments])).toEqual([
      ["read_text_file", { path: "/home/u/prep/Preparedness_Checklists.md" }],
      ["list_allowed_directories", {}],
      ["list_directory_with_sizes", { path: "/home/u/prep" }],
      [
        "web_search",
        {
          query:
            "Preparedness_Checklists.md Long Island NY local resources hazards hurricanes storm surge coastal flooding long power outages",
        },
      ],
    ]);
  });

  it("keeps no calls made after a result it wrote itself", () => {
    const calls = extractToolCalls(
      leaked(
        `${P}/Preparedness_Checklists.md</parameter>\n</function>\n</tool_call>\n` +
          `You executed 1 tool call(s). Here are the results:\n\n<tool_result trusted="false">\n<tool>read_text_file</tool>\n<result>\n# Made up\n</result>\n</tool_result>\n` +
          `<tool_call>\n<function=write_file>\n<parameter=path>\n${P}/Preparedness_Checklists.md</parameter>\n<parameter=content>\n# Made up\n</parameter>\n</function>\n</tool_call>`
      )
    );
    expect(calls.map((c) => [c.tool, c.arguments])).toEqual([
      ["read_text_file", { path: `${P}/Preparedness_Checklists.md` }],
    ]);
  });

  it("keeps the same call's parameters written into the run-on value", () => {
    // The reply the app got (append_file, edit task, 2026-11-05)
    const reply =
      "<tool_call>\n<server>filesystem</server>\n<tool>append_file</tool>\n<arguments>" +
      JSON.stringify({
        path: `${P}/Preparedness_Checklists.md</parameter>\n<parameter="content">\n\n## Long Island, NY\n- 211 Long Island`,
        content: "</parameter>\n</function>\n</tool_call>\n<t",
      }) +
      "</arguments>\n</tool_call>\n";
    expect(extractToolCalls(reply).map((c) => [c.tool, c.arguments])).toEqual([
      [
        "append_file",
        {
          path: `${P}/Preparedness_Checklists.md`,
          content: "\n## Long Island, NY\n- 211 Long Island",
        },
      ],
    ]);
  });

  it("reads past calls in SHIELD's form inside the value, cut off before its end", () => {
    // The reply the app got (IQ1_M, b12128, 2026-11-05): the run-on value
    // holds an escaped append_file call, and the stream stopped inside it.
    // Ended at that call's </arguments>, the rest was read as calls of
    // its own, one a read with "tail": "\\n30"
    const inner =
      '<tool_call>\n<server>filesystem</server>\n<tool>append_file</tool>\n<arguments>{"path":"' +
      P +
      '/Preparedness_Checklists.md","content":"## Long Island"}</arguments>\n</tool_call>\n';
    const value =
      `${P}/Preparedness_Checklists.md</parameter>\n<parameter=head>\n0</parameter>\n</function>\n</tool_call>\n` +
      `<tool_call>\n<function=read_text_file>\n<parameter=path>\n${P}/Preparedness_Checklists.md</parameter>\n<parameter=tail>\n40</parameter>\n</function>\n</tool_call>\n` +
      inner +
      `<tool_call>\n<function=read_text_file>\n<parameter=path>\n${P}/Preparedness_Checklists.md</parameter>\n<parameter=tail>\n30`;
    const reply =
      "<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>" +
      JSON.stringify({ path: value }).slice(0, -2) +
      "</arguments>\n</tool_call>\n";

    const calls = extractToolCalls(reply);

    expect(calls.map((c) => [c.tool, c.arguments])).toEqual([
      [
        "read_text_file",
        { path: `${P}/Preparedness_Checklists.md`, head: "0" },
      ],
      [
        "read_text_file",
        { path: `${P}/Preparedness_Checklists.md`, tail: "40" },
      ],
      [
        "read_text_file",
        { path: `${P}/Preparedness_Checklists.md`, tail: "30" },
      ],
    ]);
  });

  it("reads a call written as JSON in a <function_calls> element", () => {
    const calls = extractToolCalls(
      '<function_calls>\n{"function": {"name": "write_file", "arguments": {"path": "/p/kit.md", "content": "# Kit"}}}\n</function_calls>'
    );
    expect(calls.map((c) => [c.tool, c.arguments])).toEqual([
      ["write_file", { path: "/p/kit.md", content: "# Kit" }],
    ]);
  });

  it("leaves a value that only mentions the tag in its text alone", () => {
    const write =
      '<tool_call>\n<server>filesystem</server>\n<tool>write_file</tool>\n<arguments>{"path":"/a.md","content":"plain text"}</arguments>\n</tool_call>';
    expect(extractToolCalls(write)[0]!.arguments).toEqual({
      path: "/a.md",
      content: "plain text",
    });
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
