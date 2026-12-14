/** A search's words as an FTS5 query, and how many of them a text contains */

/** Words that say nothing about what to find */
const STOPWORDS = new Set(
  (
    "a an and are as at be been being but by can could did do does done for from had has have how i if in into is it its " +
    "just let lets me my no not of on or our please so some than that the their them then there these they this those to " +
    "too up us was we were what when where which who why will with would you your yes ok okay thanks also again any all " +
    "about more most other only very should shall may might must get got make made use using used one two now here out"
  ).split(" ")
);

/**
 * The words to search for, split the way the index splits text
 * ("set-radio.ps1" is "set", "radio", "ps1"): lower-case, no stopwords.
 */
export function queryTerms(text: string, max = 12): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms: string[] = [];
  for (const word of words) {
    if (word.length < 2 || STOPWORDS.has(word) || terms.includes(word)) {
      continue;
    }
    terms.push(word);
    if (terms.length === max) break;
  }
  return terms;
}

/** An FTS5 query matching any of the terms */
export function ftsQuery(terms: string[]): string {
  return terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(" OR ");
}

/** A rough stem, so "fixed" finds "fixes" when counting matched terms */
function stem(word: string): string {
  return word.replace(/(ies|ing|ed|es|s|ly)$/, "") || word;
}

/** How many of the terms the text contains */
export function matchedTerms(text: string, terms: string[]): number {
  const lowered = text.toLowerCase();
  return terms.filter((term) => lowered.includes(stem(term))).length;
}
