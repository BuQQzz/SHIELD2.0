import { describe, expect, it, vi } from "vitest";
import {
  finishedPages,
  processMCPToolCalls,
  withPageCheck,
} from "./mcpMessageHandler";

const call = (tool: string, path: string) => ({
  serverName: "filesystem",
  tool,
  arguments: { path, content: "<html></html>" },
});
const ok = { success: true, data: "Successfully wrote to /p/spend.html" };

describe("withPageCheck (g21 step 1)", () => {
  it("adds what the page reported after a write to an .html file", async () => {
    const check = vi.fn(async () => ({
      errors: [
        "Uncaught TypeError: (d.getMonth(...) + 1).padStart is not a function (spend.html, line 162)",
      ],
      blocked: [],
    }));
    const out = await withPageCheck(
      call("write_file", "/p/spend.html"),
      ok,
      check
    );
    expect(check).toHaveBeenCalledWith("/p/spend.html");
    expect(String(out.data)).toContain("Successfully wrote");
    expect(String(out.data)).toContain(
      "padStart is not a function (spend.html, line 162)"
    );
    expect(String(out.data)).toContain(
      "Fix these before you tell the user it works."
    );
  });

  it("says a clean page loaded, and names blocked addresses", async () => {
    const out = await withPageCheck(
      call("edit_file", "/p/index.htm"),
      ok,
      async () => ({
        errors: [],
        blocked: ["https://cdn.example.com/chart.js"],
      })
    );
    expect(String(out.data)).toContain("it loaded with no errors");
    expect(String(out.data)).toContain("- https://cdn.example.com/chart.js");
  });

  it("says when the page has no design, naming a stylesheet it leaves out", async () => {
    const report = async (css: string[]) =>
      String(
        (
          await withPageCheck(call("edit_file", "/p/index.html"), ok, () =>
            Promise.resolve({ errors: [], blocked: [], unstyled: { css } })
          )
        ).data
      );
    expect(await report(["styles.css"])).toContain(
      "does not load styles.css, which is in its folder"
    );
    expect(await report([])).toContain("it has no stylesheet or styles");
  });

  it("reports on a page once as it is read, and again after a change", async () => {
    const check = vi.fn(async () => ({
      errors: [],
      blocked: [],
      phone: {
        over: 101,
        wide: ["div.row (101 px)"],
        overlaps: [],
        noViewport: false,
      },
    }));
    const checked = new Set<string>();
    const run = async (tool: string, path = "/p/index.html") =>
      String((await withPageCheck(call(tool, path), ok, check, checked)).data);
    const first = await run("read_text_file");
    expect(first).toContain("101 px too wide");
    expect(first).toContain("Sticking out: div.row (101 px).");
    // First: the end of a long page is cut off to fit the window
    expect(first).toMatch(/^SHIELD opened index\.html[\s\S]*The file:\n/);
    expect(first.endsWith(ok.data)).toBe(true);
    expect(await run("read_text_file")).toBe(ok.data);
    // A stylesheet changes how the page looks too
    await run("edit_file", "/p/styles.css");
    expect(await run("read_text_file")).toContain("101 px too wide");
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("says when a page fits a phone, and when it has no viewport line", async () => {
    const report = async (
      over: number,
      noViewport: boolean,
      overlaps: [string, string][] = []
    ) =>
      String(
        (
          await withPageCheck(call("edit_file", "/p/index.html"), ok, () =>
            Promise.resolve({
              errors: [],
              blocked: [],
              phone: { over, wide: [], overlaps, noViewport },
            })
          )
        ).data
      );
    expect(await report(0, false)).toContain("nothing sticks out sideways");
    expect(await report(0, false)).toContain("no text overlaps");
    const over = await report(0, false, [
      ['.chip "Small batch"', '.label "The morning bake"'],
    ]);
    expect(over).toContain('.chip "Small batch" and .label "The morning bake"');
    expect(over).not.toContain("no text overlaps");
    expect(await report(590, true)).toContain('<meta name="viewport"');
  });

  it("leaves other files, failed calls and relative paths alone", async () => {
    const check = vi.fn(async () => ({ errors: ["x"], blocked: [] }));
    await withPageCheck(call("write_file", "/p/spend.py"), ok, check);
    await withPageCheck(call("list_directory", "/p/spend.html"), ok, check);
    await withPageCheck(call("write_file", "spend.html"), ok, check);
    const failed = { success: false, error: "denied" };
    expect(
      await withPageCheck(call("write_file", "/p/spend.html"), failed, check)
    ).toBe(failed);
    expect(check).not.toHaveBeenCalled();
  });
});

describe("the finished page, before the turn ends (2026-12-30)", () => {
  const good = { errors: [], blocked: [], scripts: ["main.js"] };
  const toolCall = (tool: string, path: string) => ({
    serverName: "filesystem",
    tool,
    arguments: { path, edits: [] },
  });
  const fits = { over: 0, wide: [], overlaps: [], noViewport: false };

  it("says nothing about a good page, and counts its scripts as run", async () => {
    const out = await finishedPages(["/p/index.html"], async () => ({
      ...good,
      phone: fits,
    }));
    expect(out).toEqual({ say: null, ran: ["main.js"] });
  });

  it("names what is wrong, and does not count a failing script as run", async () => {
    const out = await finishedPages(["/p/index.html"], async () => ({
      ...good,
      errors: ["menu is not defined (main.js, line 3)"],
    }));
    expect(out.say).toContain("menu is not defined (main.js, line 3)");
    expect(out.say).toContain("the finished index.html");
    expect(out.ran).toEqual([]);
  });

  it("points out a part that is in the page twice", async () => {
    const report = async () => ({
      ...good,
      phone: fits,
      repeated: ["order", "order-form"],
    });
    const out = await finishedPages(["/p/index.html"], report);
    expect(out.say).toContain("probably in it twice: order, order-form.");
    // And right after the edit that added it
    const edited = await withPageCheck(
      toolCall("edit_file", "/p/index.html"),
      ok,
      report
    );
    expect(String(edited.data)).toContain("twice: order, order-form.");
  });

  it("sends the model back for text that cannot be read (2026-12-30)", async () => {
    const { say } = await finishedPages(["/p/index.html"], async () => ({
      ...good,
      faint: [
        ['a.btn "Order Ahead"', "rgb(122, 90, 70)", "rgb(196, 98, 29)"],
      ] as [string, string, string][],
    }));
    expect(say).toContain(
      'a.btn "Order Ahead" is rgb(122, 90, 70) on rgb(196, 98, 29)'
    );
  });

  it("names smaller things on a phone, without sending the model back for them", async () => {
    const report = async () => ({
      ...good,
      phone: {
        ...fits,
        behind: [['span.b5 "🍰"', 'h1 "Bread"']] as [string, string][],
        cramped: ['div.label "Baked fresh, daily" (3 lines in 79 px)'],
        zooms: ["input#name"],
      },
    });
    expect((await finishedPages(["/p/index.html"], report)).say).toBeNull();
    const read = await withPageCheck(
      toolCall("read_text_file", "/p/index.html"),
      ok,
      report
    );
    expect(String(read.data)).toContain('span.b5 "🍰" at h1 "Bread"');
    expect(String(read.data)).toContain("3 lines in 79 px");
    expect(String(read.data)).toContain("zoom in when tapped: input#name");
    expect(String(read.data)).not.toContain("ask them which part");
    // With nothing at all to name, it says who can tell
    const clean = await withPageCheck(
      toolCall("read_text_file", "/p/index.html"),
      ok,
      async () => ({ ...good, phone: fits })
    );
    expect(String(clean.data)).toContain("ask them which part");
  });

  it("leaves out errors that may come from refused addresses", async () => {
    const out = await finishedPages(["/p/index.html"], async () => ({
      errors: ["Chart is not defined"],
      blocked: ["https://cdn.example.com/chart.js"],
    }));
    expect(out).toEqual({ say: null, ran: [] });
  });

  const call = (path: string) =>
    `<tool_call>\n<server>filesystem</server>\n<tool>write_file</tool>\n<arguments>${JSON.stringify({ path, content: "x" })}</arguments>\n</tool_call>`;
  const turn = async (
    checkPage: () => Promise<unknown>,
    replies: string[],
    first = "/p/index.html"
  ) => {
    vi.stubGlobal("window", { conversations: { checkPage } });
    const continueConversation = vi.fn();
    for (const reply of replies)
      continueConversation.mockResolvedValueOnce(reply);
    try {
      await processMCPToolCalls(
        {
          id: `finished-${first}-${replies.length}-${Math.random()}`,
          role: "assistant",
          content: call(first),
          timestamp: new Date(),
        },
        {
          onToolCallDetected: vi
            .fn()
            .mockResolvedValue({ success: true, data: "ok" }),
          addMessage: vi.fn(),
          continueConversation,
          maxToolRounds: 6,
          remindToRun: true,
        }
      );
    } finally {
      vi.unstubAllGlobals();
    }
    return continueConversation.mock.calls.map((c) => String(c[0]));
  };

  it("opens the page once more when its script came after it, without a reminder to run it", async () => {
    const check = vi.fn(async () => ({ ...good, phone: fits }));
    const said = await turn(check, [call("/p/js/main.js"), "It is ready."]);
    expect(check).toHaveBeenCalledTimes(2);
    expect(said).toHaveLength(2);
    expect(said.some((text) => text.includes("nothing has run"))).toBe(false);
  });

  it("does not ask to run a script when the page itself changed last", async () => {
    const check = vi.fn(async () => ({ ...good, phone: fits }));
    const said = await turn(
      check,
      [call("/p/index.html"), "It is ready."],
      "/p/js/main.js"
    );
    expect(said.some((text) => text.includes("nothing has run"))).toBe(false);
  });

  it("does not open it again when nothing changed after the last look", async () => {
    const check = vi.fn(async () => ({ ...good, phone: fits }));
    await turn(check, ["It is ready."]);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("tells the model once about a problem in the finished page", async () => {
    const check = vi.fn(async () => ({
      ...good,
      phone: { ...fits, over: 40, wide: ["div.menu (40 px)"] },
    }));
    const said = await turn(check, [
      call("/p/css/style.css"),
      "It is ready.",
      call("/p/css/style.css"),
      "Fixed.",
    ]);
    const told = said.filter((text) =>
      text.includes("the finished index.html")
    );
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("40 px too wide");
  });

  it("still asks to run a script no opened page loads", async () => {
    const said = await turn(
      vi.fn(async () => good),
      ["Done.", "It runs."],
      "/p/tool.js"
    );
    expect(said.at(-1)).toContain("you changed tool.js");
  });
});
