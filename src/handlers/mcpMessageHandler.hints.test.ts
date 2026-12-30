import { describe, expect, it, vi } from "vitest";
import { processMCPToolCalls } from "./mcpMessageHandler";
import type { Message } from "../hooks/useLlama";

describe("multi-round tool chaining", () => {
  it("never runs a call from a reply that copied a removal note", async () => {
    const onToolCallDetected = vi.fn();
    const addMessage = vi.fn();
    await processMCPToolCalls(
      {
        id: "assistant-copied",
        role: "assistant",
        content:
          '<tool_call>\n<server>filesystem</server>\n<tool>write_file</tool>\n<arguments>{"path":"/p/a.md"}</arguments>\n</tool>\n[SHIELD removed from your context to save space: 6,736 characters of the call above. The call already ran.]',
        timestamp: new Date(),
      },
      {
        onToolCallDetected,
        addMessage,
        continueConversation: vi.fn().mockResolvedValue("ok"),
        maxToolRounds: 3,
      }
    );
    expect(onToolCallDetected).not.toHaveBeenCalled();
    const result = addMessage.mock.calls[0]?.[0] as Message;
    expect(result.content).toContain("copied one of SHIELD's notes");
    expect(result.content).toContain("path and the whole content");
    expect(result.content).not.toContain("length limit");
  });

  it("says when append_file put code below a script's __main__ block", async () => {
    const helper = "def write_xlsx(rows):\n    return len(rows)\n";
    const file = `def main():\n    write_xlsx([])\n\n\nif __name__ == "__main__":\n    main()\n${helper}`;
    const addMessage = vi.fn();
    const append = (path: string) =>
      processMCPToolCalls(
        {
          id: `assistant-append-${path}`,
          role: "assistant",
          content: `<tool_call>\n<server>filesystem</server>\n<tool>append_file</tool>\n<arguments>${JSON.stringify({ path, content: helper })}</arguments>\n</tool_call>`,
          timestamp: new Date(),
        },
        {
          onToolCallDetected: vi
            .fn()
            .mockResolvedValue({ success: true, data: "Appended." }),
          addMessage,
          continueConversation: vi.fn().mockResolvedValue("ok"),
          maxToolRounds: 1,
          readFile: vi.fn().mockResolvedValue(file),
        }
      );

    await append("/p/spend.py");
    const noted = (addMessage.mock.calls[0]?.[0] as Message).content;
    expect(noted).toContain("Appended.");
    expect(noted).toContain("block at line 5 of spend.py");

    // Not for other files, nor when the block comes after the new text
    addMessage.mockClear();
    await append("/p/notes.md");
    expect((addMessage.mock.calls[0]?.[0] as Message).content).not.toContain(
      "__main__"
    );
  });

  it("says when Python text opens a triple-quoted string it never closes", async () => {
    const run = async (
      tool: string,
      args: Record<string, unknown>,
      file: string
    ) => {
      const addMessage = vi.fn();
      await processMCPToolCalls(
        {
          id: `assistant-quote-${tool}-${JSON.stringify(args).length}`,
          role: "assistant",
          content: `<tool_call>\n<server>filesystem</server>\n<tool>${tool}</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>`,
          timestamp: new Date(),
        },
        {
          onToolCallDetected: vi
            .fn()
            .mockResolvedValue({ success: true, data: "OK" }),
          addMessage,
          continueConversation: vi.fn().mockResolvedValue("ok"),
          maxToolRounds: 1,
          readFile: vi.fn().mockResolvedValue(file),
        }
      );
      return (addMessage.mock.calls[0]?.[0] as Message).content;
    };
    // g13 step 14: a docstring closed with one quote
    const added =
      'def _audit(action, detail):\n    """Append one line to the audit log so every\n    change is recorded with a timestamp and profile."\n    pass\n';
    const file = `import os\n\n\n${added}\ndef main():\n    """Run."""\n`;
    const noted = await run(
      "edit_file",
      {
        path: "/p/spend.py",
        edits: [{ oldText: "import os\n", newText: `import os\n\n\n${added}` }],
      },
      file
    );
    expect(noted).toContain("opens a triple-quoted string at line 5");
    expect(noted).toContain('"""Append one line to the audit log so every');

    // Balanced text, an edit that only moves a closing quote, other files
    expect(
      await run(
        "edit_file",
        {
          path: "/p/spend.py",
          edits: [{ oldText: "x", newText: '"""Doc."""' }],
        },
        file
      )
    ).not.toContain("triple-quoted");
    expect(
      await run(
        "edit_file",
        {
          path: "/p/spend.py",
          edits: [{ oldText: 'every\n    """', newText: 'every."""' }],
        },
        file
      )
    ).not.toContain("triple-quoted");
    expect(
      await run("append_file", { path: "/p/notes.md", content: '"""' }, file)
    ).not.toContain("triple-quoted");
    expect(
      await run("write_file", { path: "/p/a.py", content: added }, added)
    ).toContain("opens a triple-quoted string at line 2");
  });

  it("shows a big read of a code file in part, with an outline", async () => {
    const lines = Array.from({ length: 500 }, (_, i) =>
      i % 50 === 0 ? `def step_${i + 1}(args):` : `    x = ${i + 1}`
    );
    const file = `${lines.join("\n")}\n`;
    const read = async (
      args: Record<string, unknown>,
      data: string,
      disk = file
    ) => {
      const addMessage = vi.fn();
      await processMCPToolCalls(
        {
          id: `assistant-read-${JSON.stringify(args)}`,
          role: "assistant",
          content: `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>`,
          timestamp: new Date(),
        },
        {
          onToolCallDetected: vi
            .fn()
            .mockResolvedValue({ success: true, data }),
          addMessage,
          continueConversation: vi.fn().mockResolvedValue("ok"),
          maxToolRounds: 1,
          readFile: vi.fn().mockResolvedValue(disk),
        }
      );
      return (addMessage.mock.calls[0]?.[0] as Message).content;
    };

    const whole = await read({ path: "/p/spend.py" }, file);
    expect(whole).toContain(
      "spend.py has 500 lines. You asked for 500 of them (lines 1-500)"
    );
    expect(whole).toContain("Lines 1-200:");
    expect(whole).toContain("    x = 200\n");
    expect(whole).not.toContain("    x = 201\n");
    expect(whole).toContain("51: def step_51(args)");
    expect(whole).toContain("451: def step_451(args)");
    expect(whole).toContain("sed -n 'START,ENDp' /p/spend.py");

    // A tail read keeps its end, numbered as in the file
    const tail = await read(
      { path: "/p/spend.py", tail: 370 },
      `${lines.slice(-370).join("\n")}\n`
    );
    expect(tail).toContain("(lines 131-500)");
    expect(tail).toContain("Lines 301-500:");
    expect(tail).toContain("    x = 500");
    expect(tail).not.toContain("    x = 300\n");

    // head and tail together read the whole file: say so, and give the range
    const both = await read({ path: "/p/spend.py", head: 346, tail: 80 }, file);
    expect(both).toContain("You sent head 346 and tail 80");
    expect(both).toContain("not a range, so it read the whole file");
    expect(both).toContain("For lines 346-425: sed -n '346,425p' /p/spend.py");
    expect(both).not.toContain("You asked for");
    expect(both).toContain("Lines 1-200:");

    // Small reads and other files are left as they are
    const small = await read(
      { path: "/p/spend.py", head: 40 },
      lines.slice(0, 40).join("\n")
    );
    expect(small).not.toContain("Outline");
    // A web page too, with its sections in the outline
    const page = [
      "<style>",
      "/* ---- Hero ---- */",
      ...Array.from({ length: 400 }, (_, i) => `.a${i} { color: red; }`),
      "</style>",
      '<section id="menu">',
      "<p>Bread</p>",
    ].join("\n");
    const shownPage = await read({ path: "/p/index.html" }, page, page);
    expect(shownPage).toContain("2: /* ---- Hero ---- */");
    expect(shownPage).toContain('404: <section id="menu">');
    expect(shownPage).not.toContain("Bread");
    const notes = await read({ path: "/p/notes.md" }, file);
    expect(notes).not.toContain("Outline");
  });

  it("asks once to run changed code before the turn ends (g28 step 17)", async () => {
    const edit = `<tool_call>\n<server>filesystem</server>\n<tool>edit_file</tool>\n<arguments>{"path":"/p/spend.py","edits":[{"oldText":"a","newText":"b"}]}</arguments>\n</tool_call>`;
    const run = (remindToRun: boolean, replies: string[]) => {
      const continueConversation = vi.fn();
      for (const reply of replies)
        continueConversation.mockResolvedValueOnce(reply);
      return processMCPToolCalls(
        {
          id: `assistant-remind-${remindToRun}-${replies.length}`,
          role: "assistant",
          content: edit,
          timestamp: new Date(),
        },
        {
          onToolCallDetected: vi
            .fn()
            .mockResolvedValue({ success: true, data: "ok" }),
          addMessage: vi.fn(),
          continueConversation,
          maxToolRounds: 5,
          remindToRun,
        }
      ).then(() => continueConversation.mock.calls.map((c) => String(c[0])));
    };
    const reminded = await run(true, [
      "Done, import added.",
      "I ran it: works.",
    ]);
    expect(reminded).toHaveLength(2);
    expect(reminded[1]).toContain("you changed spend.py");
    // Once only, and not for a model without the switch
    const ranCmd = `<tool_call>\n<server>terminal</server>\n<tool>run_command</tool>\n<arguments>{"command":"cd /p && python3 spend.py list"}</arguments>\n</tool_call>`;
    const afterRun = await run(true, [ranCmd, "Works."]);
    expect(afterRun.some((t) => t.includes("you changed"))).toBe(false);
    expect(await run(false, ["Done."])).toHaveLength(1);
  });
});
