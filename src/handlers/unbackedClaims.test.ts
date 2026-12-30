import { describe, expect, it } from "vitest";
import type { Message } from "../hooks/useLlama";
import { claimsIn, unbackedClaimsNote } from "./unbackedClaims";

const PAGE = "/p/index.html";
const html = `<section class="about"><p>Baking for three generations, since 1998.</p>
<div><strong>28</strong> <span>years baking</span></div><div><b>3</b> <i>generations</i></div></section>
<section><h2>What our neighbours say</h2>
<p>“The sourdough is the best in town. I never buy bread anywhere else.”</p><b>Maria R.</b><small>Regular since 2019</small></section>
<footer>© 2026 Sunrise Bakery. Open since 7am.</footer>`;

let id = 0;
const message = (role: Message["role"], content: string, extra = {}) =>
  ({
    id: String(id++),
    role,
    content,
    timestamp: new Date(),
    ...extra,
  }) as Message;
const user = (text: string) => message("user", text);
const call = (tool: string, args: object) =>
  message(
    "assistant",
    `<tool_call><server>filesystem</server><tool>${tool}</tool><arguments>${JSON.stringify(args)}</arguments></tool_call>`
  );
const result = (tool: string, content = "ok") =>
  message("user", content, {
    toolResult: { tool, serverName: "filesystem", success: true, target: PAGE },
  });
const write = (content = html) => [
  call("write_file", { path: PAGE, content }),
  result("write_file"),
];
const note = (messages: Message[], file = html) =>
  unbackedClaimsNote(messages, async () => file);
const done = message("assistant", "Your website is ready.");

describe("claimsIn", () => {
  it("finds figures across tags, and quotes only among reviews", () => {
    const { figures, quotes } = claimsIn(html);
    expect(figures).toEqual([
      "since 1998",
      "28 years baking",
      "three generations",
      "3 generations",
    ]);
    expect(quotes).toHaveLength(1);
    expect(
      claimsIn(
        '<p>He wrote "a long sentence that nobody else said to him".</p>'
      ).quotes
    ).toEqual([]);
  });
});

describe("unbackedClaimsNote", () => {
  it("lists what nobody gave the model, each once", async () => {
    const text = await note([user("i need a website"), ...write(), done]);
    expect(text).toContain("Review: “The sourdough is the best in town.");
    expect(text).toContain("“since 1998”");
    expect(text).toContain("“28 years baking”");
    expect(text.match(/generations/g)).toHaveLength(1);
    expect(text).not.toContain("2019");
  });

  it("leaves out what the user said, also counted from a year", async () => {
    const text = await note([
      user(
        `we opened in 1998, 3 generations now. a customer wrote: "The sourdough is the best in town. I never buy bread anywhere else."`
      ),
      ...write(),
      done,
    ]);
    // The years since then depend on today's date
    expect(text).not.toMatch(/1998|generations|Review/);
  });

  it("knows the years from the year the user gave", async () => {
    const page = `<p>${new Date().getFullYear() - 1998} years baking</p>`;
    expect(
      await note([user("open since 1998"), ...write(page), done], page)
    ).toBe("");
  });

  it("leaves out what was in the user's own page already", async () => {
    expect(
      await note([
        user("make it prettier"),
        call("read_text_file", { path: PAGE }),
        result("read_text_file", html),
        ...write(),
        done,
      ])
    ).toBe("");
  });

  it("still knows its own claims after reading the page again", async () => {
    expect(
      await note([
        user("i need a website"),
        ...write(),
        call("read_text_file", { path: PAGE }),
        result("read_text_file", html),
        done,
      ])
    ).toContain("since 1998");
  });

  it("says each claim once in a chat, and only while it is there", async () => {
    const first = [user("i need a website"), ...write()];
    const recordNote = await note([...first, done]);
    const told = { ...done, recordNote };
    expect(await note([...first, told, user("thanks"), done])).toBe("");
    expect(await note([...first, done], "<p>Empty now</p>")).toBe("");
  });

  it("stays quiet about reviews the reply calls placeholders", async () => {
    const own = message(
      "assistant",
      "Done.\n- The three reviews are placeholders, send me real ones."
    );
    const text = await note([user("i need a website"), ...write(), own]);
    expect(text).not.toContain("Review");
    expect(text).toContain("since 1998");
    const makeover = message(
      "assistant",
      "I gave it a real makeover, with customer testimonials."
    );
    expect(
      await note([user("prettier please"), ...write(), makeover])
    ).toContain("Review");
  });

  it("says nothing without a page", async () => {
    expect(
      await note([
        user("write notes"),
        call("write_file", { path: "/p/notes.md", content: html }),
        done,
      ])
    ).toBe("");
  });
});
