import { describe, expect, it } from "vitest";
import {
  cutOffToolCall,
  closeOpenBrackets,
  dropTrailingClosers,
  escapeStrayQuotes,
  extractToolCalls,
  repairJsonStrings,
  unescapeClosingQuote,
  unescapeKeyQuotes,
  unreadableToolCall,
} from "./toolCallParsing";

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
