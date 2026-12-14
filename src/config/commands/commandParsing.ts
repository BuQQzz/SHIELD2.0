/** A command line cut into its stages and words, for PowerShell and sh */

/**
 * Anything that could start a second command, redirect output, expand a
 * variable or evaluate an expression - or, with ":", name a drive, a
 * PowerShell provider (Env:, HKLM:) or a URL.
 */
export const UNSAFE = /[;&<>`$(){}[\]@:]|\|\|/;

/** Line breaks (including Unicode ones), tabs and other control characters */
export function hasControlCharacter(text: string): boolean {
  return [...text].some((char) => {
    const code = char.charCodeAt(0);
    return (
      code < 0x20 ||
      code === 0x7f ||
      code === 0x85 ||
      code === 0x2028 ||
      code === 0x2029
    );
  });
}

/**
 * The command split into pipeline stages of words, quotes removed; null
 * when a quote is left open. PowerShell's: sh commands are split by
 * `shCommands`.
 */
export function stages(command: string): string[][] | null {
  const result: string[][] = [[]];
  let word = "";
  let inWord = false;
  let quote: string | null = null;
  const endWord = () => {
    if (inWord) result[result.length - 1]!.push(word);
    word = "";
    inWord = false;
  };
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
    } else if (char === "|") {
      endWord();
      result.push([]);
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word += char;
      inWord = true;
    }
  }
  if (quote) return null;
  endWord();
  return result;
}

/**
 * Outside quotes in sh: anything that could redirect output, expand a
 * variable or an expression, run a command in the background or glob a
 * set ("!" is history and negation). ";", "&&", "||" and "|" are read by
 * `shCommands` instead.
 */
const SH_UNQUOTED_UNSAFE = /[<>`$(){}[\]@:!]/;

/** In double quotes sh still expands these */
const SH_DOUBLE_QUOTED_UNSAFE = /[`$!]/;

/**
 * An sh command line split into its commands - the stages of a pipe and
 * the commands joined by ";", "&&" or "||" - as words, read as sh reads
 * them; null when anything in it could do more than run those commands.
 *
 * Quotes and backslashes follow sh, so the words are the ones each command
 * gets: in single quotes every character is itself; in double quotes a
 * backslash escapes only $ ` " and \, and $ ` ! still ask; outside quotes
 * "\x" is a plain "x" (an escaped "|" joins no pipe, "\-o" is the option
 * "-o"). Characters are judged where sh would act on them: before this,
 * every backslash, every "$" (even in grep -n '^---$') and every ";"
 * asked, and Bonsai 2's read-only checks in a six-request session needed
 * approval 12 times (2026-11-07). A lone "&" (in the background) asks.
 */
export function shCommands(command: string): string[][] | null {
  const result: string[][] = [[]];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  const endWord = () => {
    if (inWord) result[result.length - 1]!.push(word);
    word = "";
    inWord = false;
  };
  const nextCommand = () => {
    endWord();
    result.push([]);
  };
  const chars = [...command];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    const next = chars[i + 1];
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
    } else if (char === "\\") {
      if (next === undefined) return null;
      word += quote === '"' && !'$`"\\'.includes(next) ? char + next : next;
      inWord = true;
      i++;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (SH_DOUBLE_QUOTED_UNSAFE.test(char)) return null;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
    } else if (char === "|") {
      if (next === "|") i++;
      nextCommand();
    } else if (char === "&") {
      if (next !== "&") return null;
      i++;
      nextCommand();
    } else if (char === ";") {
      nextCommand();
    } else if (SH_UNQUOTED_UNSAFE.test(char)) {
      return null;
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word += char;
      inWord = true;
    }
  }
  if (quote) return null;
  endWord();
  return result;
}
