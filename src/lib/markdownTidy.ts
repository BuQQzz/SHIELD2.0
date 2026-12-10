/**
 * Fixes Markdown that small models write but the parser reads another way.
 *
 * A list written straight under a line of text, with no blank line between,
 * only starts a list when it is a bullet or begins at 1. Otherwise
 * "**Originals**\n7. Backrooms\n8. Hope" is one paragraph, and every item
 * runs together on one line (2026-12-10). A blank line is put before such a
 * list. The phone app does the same (MarkdownTidy.kt).
 */
const ITEM = /^ {0,3}(\d{1,9}[.)]|[-*+])[ \t]+\S/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

export function tidyMarkdown(md: string): string {
  if (!md.includes("\n")) return md;
  const out: string[] = [];
  let inList = false;
  let prevBlank = true;
  let fence: string | null = null;
  for (const line of md.split("\n")) {
    const blank = line.trim() === "";
    if (fence !== null) {
      const t = line.replace(/^ +/, "");
      const close = t.trimEnd();
      if (
        line.length - t.length <= 3 &&
        close.startsWith(fence) &&
        [...close].every((c) => c === fence![0])
      ) {
        fence = null;
      }
    } else if (!blank) {
      const f = FENCE_OPEN.exec(line);
      if (f) {
        fence = f[1] ?? null;
        inList = false;
      } else if (ITEM.test(line)) {
        if (!prevBlank && !inList) out.push("");
        inList = true;
      } else if (inList && prevBlank && !/^[ \t]/.test(line)) {
        inList = false;
      }
    }
    out.push(line);
    prevBlank = blank;
  }
  return out.join("\n");
}
