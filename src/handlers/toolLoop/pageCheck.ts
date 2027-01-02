/**
 * Pages the model makes, opened in a hidden window (electron/services/
 * pageCheck.ts) and reported to it: after a change, at its first look, and
 * once more before the turn ends
 */

import { resultPayload, type ToolCallRequest } from "../mcpToolHandler";
import type { MCPToolResult } from "@/types/electron";

/** What a page reported as it loaded (electron/services/pageCheck.ts) */
interface PageReport {
  errors: string[];
  blocked: string[];
  unstyled?: { css: string[] };
  phone?: {
    over: number;
    wide: string[];
    overlaps: [string, string][];
    noViewport: boolean;
    behind?: [string, string][];
    cramped?: string[];
    zooms?: string[];
  };
  scripts?: string[];
  repeated?: string[];
  faint?: [string, string, string][];
}
type CheckPage = (file: string) => Promise<PageReport>;

const appCheckPage = (): CheckPage | undefined =>
  typeof window !== "undefined" ? window.conversations?.checkPage : undefined;

export const isPage = (path: unknown): path is string =>
  typeof path === "string" &&
  /\.html?$/i.test(path) &&
  /^([/\\]|[A-Za-z]:)/.test(path);

/** Pages opened again at the end of a turn, the last ones touched */
const MAX_FINISHED_PAGES = 3;

/** What a page is made of besides itself */
export const PAGE_PART = /\.(css|js|mjs)$/i;

/** The report in words, after `opened` says how the page was opened */
function pageLines(found: PageReport, opened: string): string[] {
  const lines = [
    found.errors.length > 0
      ? `${opened} and the page reported:\n${found.errors.map((e) => `- ${e}`).join("\n")}\nFix these before you tell the user it works.`
      : `${opened}: it loaded with no errors. Clicks and typing were not tried.`,
  ];
  if (found.unstyled) {
    const { css } = found.unstyled;
    lines.push(
      css.length > 0
        ? `The page has no design: it shows as plain unstyled text, because it does not load ${css.join(" or ")}, which is in its folder.`
        : `The page has no design: it has no stylesheet or styles, so it shows as plain unstyled text.`
    );
  }
  if (found.phone) {
    const { over, wide, overlaps, noViewport } = found.phone;
    lines.push(
      noViewport
        ? `On a phone the whole page shows shrunk and tiny: it has no <meta name="viewport" content="width=device-width, initial-scale=1"> line.`
        : over > 1
          ? `At phone width (390 px) the page is ${over} px too wide, so it slides sideways.${wide.length > 0 ? ` Sticking out: ${wide.join(", ")}.` : ""}`
          : `At phone width (390 px) nothing sticks out sideways${overlaps.length > 0 ? "" : " and no text overlaps"}.`
    );
    if (!noViewport && overlaps.length > 0) {
      lines.push(
        `At phone width these texts are drawn over each other: ${overlaps.map(([a, b]) => `${a} and ${b}`).join("; ")}.`
      );
    }
    const { behind = [], cramped = [], zooms = [] } = found.phone;
    const small = [
      behind.length > 0 &&
        `emoji lying over or behind text: ${behind.map(([a, b]) => `${a} at ${b}`).join("; ")}`,
      cramped.length > 0 &&
        `text squeezed into narrow boxes: ${cramped.join("; ")}`,
      zooms.length > 0 &&
        `fields with letters under 16 px, which make an iPhone zoom in when tapped: ${zooms.join(", ")}`,
    ].filter((line): line is string => Boolean(line));
    if (small.length > 0) {
      lines.push(
        `Smaller things a person may notice on a phone:\n${small.map((line) => `- ${line}`).join("\n")}`
      );
    } else if (!noViewport && over <= 1 && overlaps.length === 0) {
      lines.push(
        `If someone says it looks wrong on their phone, this check cannot see what they mean: ask them which part, or for a screenshot.`
      );
    }
  }
  if (found.faint && found.faint.length > 0) {
    lines.push(
      `Text that is hard to read against what is behind it: ${found.faint.map(([text, color, back]) => `${text} is ${color} on ${back}`).join("; ")}. Another rule may be overriding the colour meant for it.`
    );
  }
  if (found.repeated && found.repeated.length > 0) {
    lines.push(
      `These ids are on more than one element, so a part of the page is probably in it twice: ${found.repeated.join(", ")}.`
    );
  }
  if (found.blocked.length > 0) {
    lines.push(
      `It tried to reach addresses outside the computer, which this check blocks, so an error above may come from that rather than your code:\n${found.blocked.map((u) => `- ${u}`).join("\n")}`
    );
  }
  return lines;
}

/** Something in the report a visitor would see or trip over */
const pageIsWrong = (found: PageReport): boolean =>
  // Without its blocked addresses a page may fail only in this check
  (found.errors.length > 0 && found.blocked.length === 0) ||
  Boolean(found.unstyled) ||
  Boolean(found.repeated?.length) ||
  Boolean(found.faint?.length) ||
  Boolean(
    found.phone &&
    (found.phone.noViewport ||
      found.phone.over > 1 ||
      found.phone.overlaps.length > 0)
  );

/**
 * Before a turn ends: the pages it changed, or whose styles or scripts it
 * changed after they were last opened, opened once more. Bonsai 2.5 MTP wrote
 * index.html first and its css and js after, so nothing had looked at the
 * finished page; and told to run main.js it wrote a stand-in browser for it,
 * 90 s and an answer about its own test's bugs, for a person who had asked
 * for a bakery website (2026-12-30). A script that loads in its page with no
 * errors has run. `say` is for the model, only when something is wrong.
 */
export async function finishedPages(
  pages: Iterable<string>,
  checkPage: CheckPage | undefined = appCheckPage()
): Promise<{ say: string | null; ran: string[] }> {
  const ran: string[] = [];
  const wrong: string[] = [];
  for (const page of checkPage ? [...pages].slice(-MAX_FINISHED_PAGES) : []) {
    const found = await checkPage!(page).catch(() => null);
    if (!found) continue;
    if (found.errors.length === 0) ran.push(...(found.scripts ?? []));
    if (!pageIsWrong(found)) continue;
    const name = page.split(/[\\/]/).pop();
    wrong.push(
      pageLines(
        found,
        `SHIELD opened the finished ${name} in a hidden browser window (fresh storage, no network)`
      ).join("\n")
    );
  }
  return {
    ran,
    say:
      wrong.length > 0
        ? `[${wrong.join("\n\n")}\n\nFix this now, then answer the user's request again in words they would use. If it is meant to be this way, leave it and say so.]`
        : null,
  };
}

export const PAGE_TOOLS = ["write_file", "edit_file", "append_file"];
const PAGE_READS = ["read_text_file", "read_file"];

/**
 * After a change to an .html file, what the page reports as it loads in a
 * hidden window (electron/services/pageCheck.ts). A syntax check passed a
 * page that threw on load in g21 step 1, and the model could not see it
 * from the terminal (2026-11-11).
 *
 * Also with the turn's first look at a page: a user who says it is messed up
 * or looks wrong on a phone sees something the code does not show (website
 * test, 2026-12-29). `checked` holds the pages reported on since the last
 * change, so reading a page in parts reports it once.
 */
export async function withPageCheck(
  toolCall: ToolCallRequest,
  result: MCPToolResult,
  checkPage: CheckPage | undefined = appCheckPage(),
  checked = new Set<string>()
): Promise<MCPToolResult> {
  const { path } = toolCall.arguments;
  const changes = PAGE_TOOLS.includes(toolCall.tool);
  if (changes) checked.clear();
  if (
    !checkPage ||
    !result.success ||
    !(changes || PAGE_READS.includes(toolCall.tool)) ||
    !isPage(path)
  ) {
    return result;
  }
  if (checked.has(path)) return result;
  checked.add(path);
  const found = await checkPage(path).catch(() => null);
  if (!found) return result;
  const name = path.split(/[\\/]/).pop();
  // Said to be automatic: Bonsai 2.5 MTP searched for the command behind it,
  // and took the report after its edit for an old one (2026-12-30)
  const opened = changes
    ? `After this change SHIELD opened ${name} again in a hidden browser window (it does so by itself after every change; fresh storage, no network)`
    : `SHIELD opened ${name} in a hidden browser window (it does so by itself, and again after every change; fresh storage, no network)`;
  const lines = pageLines(found, opened);
  return {
    ...result,
    // Before a page that was read: a long one is cut at its end to fit the
    // window (fitToBudget), and the note went with it (2026-12-30)
    data: changes
      ? `${resultPayload(result.data)}\n\n${lines.join("\n")}`
      : `${lines.join("\n")}\n\nThe file:\n${resultPayload(result.data)}`,
  };
}

/** The pages of a turn, looked at again before it ends (finishedPages) */
export interface TurnPages {
  /** Pages this turn wrote or read */
  pages: Set<string>;
  /** One was changed since SHIELD last opened it: its styles or scripts count */
  changed: boolean;
  /** The model has been told of a problem; once per turn */
  told: boolean;
  /** Reported on since the last change (withPageCheck) */
  checked: Set<string>;
}

export const newTurnPages = (): TurnPages => ({
  pages: new Set(),
  changed: false,
  told: false,
  checked: new Set(),
});

/** Keeps `turn` up to date with a call that went through */
export function notePageCall(
  turn: TurnPages,
  toolCall: ToolCallRequest,
  success: boolean
): void {
  const { path } = toolCall.arguments ?? {};
  if (!success || typeof path !== "string") return;
  if (isPage(path)) turn.pages.add(path);
  if (!PAGE_TOOLS.includes(toolCall.tool)) return;
  if (PAGE_PART.test(path)) turn.changed = true;
  // An .html change was followed by a look at the page already
  else if (isPage(path) && turn.pages.size === 1) turn.changed = false;
}

/**
 * What to tell the model about its finished pages, or null. Scripts that ran
 * in them leave `notRun`. Also for a script the last look at its page has run
 * already: that look was a note on an edit, and did not say which it ran.
 */
export async function pagesToFix(
  turn: TurnPages,
  notRun: Set<string>
): Promise<string | null> {
  const scriptWaits = [...notRun].some((file) => PAGE_PART.test(file));
  if (!(turn.changed || scriptWaits) || turn.pages.size === 0 || turn.told) {
    return null;
  }
  turn.changed = false;
  const { say, ran } = await finishedPages(turn.pages);
  for (const script of ran) notRun.delete(script);
  if (say) {
    turn.told = true;
    console.warn("[MCP] The finished page has a problem; said once");
  }
  return say;
}
