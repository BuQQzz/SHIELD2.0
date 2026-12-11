import { describe, expect, it } from "vitest";
import { tidyMarkdown } from "./markdownTidy";

describe("tidyMarkdown", () => {
  it("starts a list written straight under text", () => {
    expect(
      tidyMarkdown(
        "**Indie sci-fi**\n7. **Backrooms** - creepy\n8. **Hope** - kaiju"
      )
    ).toBe(
      "**Indie sci-fi**\n\n7. **Backrooms** - creepy\n8. **Hope** - kaiju"
    );
  });

  it("leaves good Markdown alone", () => {
    const md =
      "Intro:\n\n1. one\n2. two\n   more of two\n\n- a\n- b\n\nText 2026 was\n7.5 million people\n---";
    expect(tidyMarkdown(md)).toBe(md);
  });

  it("does not touch code or chart fences", () => {
    const md = "Code:\n```\nx\n7. not a list\n```\nAfter\n7. yes a list";
    expect(tidyMarkdown(md)).toBe(
      "Code:\n```\nx\n7. not a list\n```\nAfter\n\n7. yes a list"
    );
  });
});
