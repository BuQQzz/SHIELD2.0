/** What a page is made of: its scripts, styles and repeated ids (pageCheck.ts) */

import fs from "fs";
import path from "path";

/** Stylesheets named at most */
const MAX_SHEETS = 5;

/**
 * Bonsai 2.5 MTP added its order form, SHIELD cleared that edit from its
 * context, and three steps later it added the form again and said all was
 * well (website test, 2026-12-30). Drawings reuse ids harmlessly.
 */
export const REPEATED_IDS = `(() => {
  const seen = new Map();
  for (const el of document.querySelectorAll("[id]"))
    if (el.id && !el.closest("svg")) seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([id]) => id).slice(0, 6);
})()`;

/** The page's own script files; a CDN's are refused and not of interest */
export const LOCAL_SCRIPTS = `[...document.scripts]
  .map((s) => s.src)
  .filter((src) => src.startsWith("file:"))
  .map((src) => decodeURIComponent(new URL(src).pathname.split("/").pop()))`;

/**
 * Whether the page shows text with no stylesheet, <style> or style attribute.
 * A page that lost its stylesheet line loads with no errors: a user's own
 * edit removed it, and Bonsai 2.5 and a 3B model then said the page was
 * fine (website test, 2026-12-29). Online ones are left out, as web fonts
 * are linked that way too. Counted, not read: a page opened from
 * disk may not read its own stylesheets' rules.
 */
export const NO_STYLES = `![...document.styleSheets].some(
    (sheet) => !/^https?:/i.test(sheet.href ?? "")
  ) &&
  document.adoptedStyleSheets.length === 0 &&
  !document.querySelector("[style]") &&
  (document.body?.innerText ?? "").trim().length > 0`;

/** Stylesheets in the page's folder, or one folder down */
export function stylesheetsNear(file: string): string[] {
  const folder = path.dirname(file);
  const found: string[] = [];
  const look = (dir: string, deeper: boolean) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && /\.css$/i.test(entry.name)) {
        found.push(path.relative(folder, full).split(path.sep).join("/"));
      } else if (deeper && entry.isDirectory()) look(full, false);
    }
  };
  look(folder, true);
  return found.slice(0, MAX_SHEETS);
}
