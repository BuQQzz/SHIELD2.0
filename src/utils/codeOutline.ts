/**
 * The definitions in a code file - functions, classes, types - as the
 * model would grep for them: the line's text and its line number
 */

/** A line that defines something in Python, JS/TS, Go, Rust or a shell */
export const DEFINITION =
  /^\s*(?:(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:def|class|function\*?|interface|type|enum|func|fn|struct|impl)\s+[\w$]+|(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>|[\w-]+\s*\(\)\s*\{)/;

/** Files whose reads are code, for the big-read outline */
export const CODE_FILE =
  /\.(py|pyw|js|jsx|mjs|cjs|ts|tsx|go|rs|rb|java|kt|cs|cpp|cc|c|h|hpp|php|swift|sh|bash|ps1|lua)$/i;

/** Web pages and stylesheets, for the big-read outline */
export const PAGE_FILE = /\.(html?|css|scss|less|vue|svelte)$/i;

/**
 * What marks a place in a page or stylesheet: its sections, headings, style
 * and script blocks, comment lines that name a part, and @media rules
 */
const PAGE_MARK =
  /^\s*(?:<(?:header|nav|main|section|article|aside|footer|form|style|script|template|h[12])\b|<!--\s*[\w=*-].*|\/\*.*\w.*\*\/\s*$|@media\b)/i;

export interface OutlineLine {
  line: number;
  text: string;
}

/**
 * Each definition in `text`, numbered from `firstLine`; with `page`, the
 * marks of a web page or stylesheet too
 */
export function outline(
  text: string,
  firstLine = 1,
  page = false
): OutlineLine[] {
  const found: OutlineLine[] = [];
  text.split("\n").forEach((line, i) => {
    if (DEFINITION.test(line) || (page && PAGE_MARK.test(line))) {
      found.push({
        line: firstLine + i,
        text: line
          .trim()
          .replace(/\s*[{:]\s*$/, "")
          .slice(0, 90),
      });
    }
  });
  return found;
}
