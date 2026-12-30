import type { Message } from "../hooks/useLlama";
import { extractToolCalls } from "./mcpToolHandler";

/**
 * Reviews and figures on a web page that nobody gave the model, shown to the
 * user under its reply (Message.recordNote). A model asked for a bakery
 * website filled it with customers' names and praise, "28 years baking" and
 * "since 1998", and its list of placeholders to replace left them out
 * (website tests, 2026-12-30). The user could have put them online as true.
 *
 * Only the user sees the note: it is never sent to the model.
 */

type ReadFile = (path: string) => Promise<string | null>;

const PAGE = /\.html?$/i;
const WRITES = new Set(["write_file", "edit_file", "append_file"]);
const MAX_PAGES = 4;
const MAX_CLAIMS = 6;

const ENTITIES: Record<string, string> = {
  amp: "&",
  quot: '"',
  ldquo: '"',
  rdquo: '"',
  "#34": '"',
  "#39": "'",
  apos: "'",
  lsquo: "'",
  rsquo: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
};

/** What a visitor reads, with one kind of quotation mark */
function pageText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&([a-z]+|#\d+);/gi, (all, name: string) => {
      return ENTITIES[name.toLowerCase()] ?? all;
    })
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ");
}

const NUMBER_WORDS =
  "two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty|fifty".split(
    "|"
  );
const NUMBER_VALUES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 30, 40, 50];
const COUNT = `(?:\\d[\\d,.]*k?|${NUMBER_WORDS.join("|")})\\s?\\+?`;

const FIGURES = [
  // "Regular since 2019" is part of a review
  /(?<!\b(?:regular|customer|client|member|guest) )\b(?:since|est\.?|established(?: in)?|founded(?: in)?)\s+(?:1[89]|20)\d\d\b/gi,
  new RegExp(
    `\\b${COUNT} (?:years?|decades?) (?:of )?(?:baking|cooking|making|serving|experience|in business|on the|in the|of|strong|together)\\b`,
    "gi"
  ),
  new RegExp(`\\b${COUNT} generations?\\b`, "gi"),
  new RegExp(
    `\\b${COUNT} (?:(?:happy|satisfied|loyal|regular|local|five-star|5-star|google) )*(?:customers|clients|reviews|families|regulars|members|projects|orders|loaves)\\b`,
    "gi"
  ),
  /\b[345]\.\d\s?(?:\/\s?5|stars?|★)/gi,
  /\baward[- ]winning\b|\bvoted (?:the )?(?:best|#1|number one)\b/gi,
];

/** Signs that quoted text on a page is a customer's */
const HAS_REVIEWS =
  /testimonial|\breviews?\b|★|word of mouth|\b(?:customers?|neighbou?rs|people|guests|clients|locals|regulars|folks)\s+(?:are\s+)?say(?:ing)?\b/i;
const QUOTE = /"([^"]{25,300})"/g;
const BLOCKQUOTE = /<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi;

interface Claims {
  figures: string[];
  quotes: string[];
}

/** The reviews and figures a page, or a piece of one, states */
export function claimsIn(html: string): Claims {
  const text = pageText(html);
  const quotes: string[] = [];
  if (HAS_REVIEWS.test(html)) {
    for (const m of text.matchAll(QUOTE)) quotes.push(m[1]!.trim());
    for (const m of html.matchAll(BLOCKQUOTE)) {
      const inner = pageText(m[1]!).trim();
      if (inner.length >= 25 && !inner.includes('"')) quotes.push(inner);
    }
  }
  const figures = FIGURES.flatMap((figure) =>
    [...text.matchAll(figure)].map((m) => m[0].trim())
  );
  return { figures, quotes };
}

const plain = (text: string) =>
  pageText(text)
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, " ")
    .trim();

/** Long enough to know a review by, short enough to survive small edits */
const key = (claim: string) => plain(claim).slice(0, 40).trim();

/** "three generations" and "3 generations" are said once */
const inDigits = (id: string) =>
  id.replace(/^[a-z]+/, (word) =>
    NUMBER_WORDS.includes(word)
      ? String(NUMBER_VALUES[NUMBER_WORDS.indexOf(word)])
      : word
  );

const has = (text: string, part: string) => ` ${text} `.includes(` ${part} `);

/**
 * Whether the user's own words give a figure: its number, as digits or as a
 * word, or the year it is counted from ("open since 1998": 28 years)
 */
function userGave(figure: string, user: string): boolean {
  if (user.includes(key(figure))) return true;
  const word = NUMBER_WORDS.find((w) => has(plain(figure), w));
  const digits = figure.match(/\d[\d,.]*/)?.[0].replace(/[,.]$/g, "");
  const value = word
    ? NUMBER_VALUES[NUMBER_WORDS.indexOf(word)]!
    : Number(digits?.replace(/,/g, ""));
  if (!Number.isFinite(value)) return false;
  const year = new Date().getFullYear();
  const same = value > 1800 ? [year - value] : [year - value, year - value - 1];
  const numbers = user.match(/\d[\d.]*/g) ?? [];
  return (
    [value, ...same].some((n) => numbers.some((have) => Number(have) === n)) ||
    NUMBER_WORDS.some(
      (w, i) => [value, ...same].includes(NUMBER_VALUES[i]!) && has(user, w)
    )
  );
}

/** A reply that says itself that these are not real */
const NOT_REAL =
  /placeholder|made[- ]up|\binvented|(?<!for )\bexample|\bsample|fictional|dummy|\breplace\b|\bswap\b|\breal (?:ones?|reviews?|quotes?|testimonials?|customers?)\b/i;

const replyText = (message: Message) =>
  message.content.replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, " ");

/**
 * The note for the last reply, or "". A claim counts when the model's own
 * calls put it in a page, it is still there, and nothing before that gave it:
 * not the user, a file that was read, or a web result. Each is said once.
 */
export async function unbackedClaimsNote(
  messages: Message[],
  readFile: ReadFile
): Promise<string> {
  const figures = new Map<string, string>();
  const quotes = new Map<string, string>();
  const pages = new Set<string>();
  let user = "";
  let sources = "";
  for (const message of messages) {
    if (message.toolResult) {
      const { tool, success, target } = message.toolResult;
      if (!WRITES.has(tool)) sources += ` ${plain(message.content)}`;
      else if (success && target && PAGE.test(target)) {
        // Last written last
        pages.delete(target);
        pages.add(target);
      }
      continue;
    }
    if (message.role === "user") {
      user += ` ${plain(message.content)}`;
      continue;
    }
    if (!message.content.includes("<tool_call>")) continue;
    for (const call of extractToolCalls(message.content)) {
      if (!WRITES.has(call.tool)) continue;
      const { path, content, edits } = call.arguments as {
        path?: unknown;
        content?: unknown;
        edits?: unknown;
      };
      if (typeof path !== "string" || !PAGE.test(path)) continue;
      const pieces: [string, string][] = Array.isArray(edits)
        ? edits.map((e) => [String(e?.newText ?? ""), String(e?.oldText ?? "")])
        : [[String(content ?? ""), ""]];
      for (const [text, before] of pieces) {
        const known = `${sources} ${plain(before)}`;
        const claims = claimsIn(text);
        for (const claim of claims.figures) {
          if (!known.includes(key(claim))) figures.set(key(claim), claim);
        }
        for (const claim of claims.quotes) {
          if (!known.includes(key(claim))) quotes.set(key(claim), claim);
        }
      }
    }
  }
  if (figures.size + quotes.size === 0) return "";

  let now = "";
  for (const page of [...pages].slice(-MAX_PAGES)) {
    now += ` ${plain((await readFile(page).catch(() => null)) ?? "")}`;
  }
  const replies = messages.filter((m) => m.role === "assistant");
  const saidBefore = plain(replies.map((m) => m.recordNote ?? "").join(" "));
  const owned = replies
    .flatMap((m) => replyText(m).split("\n"))
    .filter((line) => NOT_REAL.test(line))
    .map(plain)
    .join(" ");

  const lines: string[] = [];
  const reviews = [...quotes].filter(
    ([id]) => now.includes(id) && !user.includes(id) && !saidBefore.includes(id)
  );
  if (reviews.length > 0 && !/\b(review|testimonial|quote)s?\b/.test(owned)) {
    // Each by its first words, so that it is known as said the next time
    for (const [, quote] of reviews.slice(0, MAX_CLAIMS)) {
      lines.push(
        `- Review: “${quote.length > 70 ? `${quote.slice(0, 70).trimEnd()}…` : quote}”`
      );
    }
    if (reviews.length > MAX_CLAIMS) {
      lines.push(`- and ${reviews.length - MAX_CLAIMS} more reviews`);
    }
  }
  const alike = new Set(
    [...figures.keys()].filter((id) => saidBefore.includes(id)).map(inDigits)
  );
  const stated = [...figures].filter(
    ([id, claim]) =>
      now.includes(id) &&
      !owned.includes(id) &&
      !userGave(claim, user) &&
      !alike.has(inDigits(id)) &&
      alike.add(inDigits(id))
  );
  for (const [, claim] of stated.slice(0, MAX_CLAIMS)) {
    lines.push(`- “${claim}”`);
  }
  if (lines.length === 0) return "";
  return [
    "SHIELD's record: nothing you said backs these up. Check that they are true, or take them out, before you share the page.",
    ...lines,
  ].join("\n");
}
