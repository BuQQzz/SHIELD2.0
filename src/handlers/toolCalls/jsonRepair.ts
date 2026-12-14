/**
 * Reading the almost-JSON models write as tool arguments: each repair
 * fixes one way they got it wrong, and parseJson tries them in turn
 */

const VALID_JSON_ESCAPES = `"\\/bfnrtu`;

/**
 * Make string literals in almost-JSON legal.
 *
 * Models writing multi-line values (file content, edit_file oldText/newText)
 * routinely put raw line breaks inside JSON strings, and sometimes single
 * backslashes in Windows paths. Both make JSON.parse throw. Only characters
 * inside string literals are touched, so structure is never rewritten.
 */
export function repairJsonStrings(input: string): string {
  let out = "";
  let inString = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }

    if (ch === "\\") {
      const next = input[i + 1];
      if (next !== undefined && VALID_JSON_ESCAPES.includes(next)) {
        out += ch + next;
        i++;
      } else {
        out += "\\\\"; // stray backslash, e.g. C:\Users
      }
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else {
      out += ch;
    }
  }

  return out;
}

/**
 * What may follow a quote that really closes a string: the end, `}`, `]`,
 * `:`, or a comma and then another value. `, "b")` is not a next value, so
 * the quotes in `f("a", "b")` stay text.
 */
const AFTER_CLOSING_QUOTE =
  /^\s*(?:$|[}\]:]|,\s*(?:"[^"\\\n]*"\s*[:,\]}]|[{[\-\d]|true|false|null))/;

/**
 * Escape double quotes that sit inside a string value.
 *
 * Writing a whole source file as a JSON string, Qwen3-Coder escaped most
 * quotes but not those in HTML inside JS template literals:
 * `<img src="${item.url}" alt="${item.title}">`. The first bare quote ended
 * the string and the call failed twice (write_file and edit_file of app.js,
 * 2026-09-24). A quote counts as closing only when valid JSON can follow it.
 * Used only after a strict parse and repairJsonStrings have both failed.
 */
export function escapeStrayQuotes(input: string): string {
  let out = "";
  let inString = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }

    if (ch === "\\") {
      out += ch + (input[i + 1] ?? "");
      i++;
      continue;
    }

    if (ch === '"') {
      if (AFTER_CLOSING_QUOTE.test(input.slice(i + 1, i + 200))) {
        inString = false;
        out += ch;
      } else {
        out += '\\"';
      }
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * A complete JSON object or array followed only by stray closing brackets,
 * with the strays removed; otherwise null.
 *
 * Qwen3-Coder ended three write_file calls in a row with `..."}\n}` - valid
 * arguments plus one extra brace. Told "not valid JSON", it sent the same
 * call again each time (setup.sh, setup.bat, 2026-09-24).
 */
export function dropTrailingClosers(input: string): string | null {
  const text = input.trim();
  if (text[0] !== "{" && text[0] !== "[") return null;

  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        const rest = text.slice(i + 1);
        return /^[\s}\]]+$/.test(rest) ? text.slice(0, i + 1) : null;
      }
    }
  }
  return null;
}

/**
 * Close what was left open, outside string literals: a `]` or `}` that does
 * not match the innermost open bracket first closes that one, and whatever
 * is still open at the end is closed.
 *
 * Bonsai 27B wrote edit_file as `"edits":[{"oldText":"...","newText":"..."]}`
 * - the edit object never closed - three times in a row, and each time was
 * told "not valid JSON" and sent the same shape again (2026-10-20).
 *
 * With `closeString`, a string still open at the end is closed first.
 * Bonsai 27B ended three write_file calls in a row with the whole file and
 * then `\n</arguments>`, never closing the content string or the object
 * (2026-10-27). Only for arguments the model ended itself, inside a whole
 * call block: a reply cut off mid-string goes to cutOffToolCall instead.
 */
export function closeOpenBrackets(
  input: string,
  { closeString = false }: { closeString?: boolean } = {}
): string | null {
  const stack: string[] = [];
  let out = "";
  let inString = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += input[i + 1] ?? "";
        i++;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]");
      out += ch;
    } else if (ch === "}" || ch === "]") {
      // close the brackets that are still open inside this one
      while (stack.length > 0 && stack[stack.length - 1] !== ch) {
        if (!stack.includes(ch)) return null; // a closer with nothing to close
        out += stack.pop();
      }
      if (stack.length === 0) return null;
      stack.pop();
      out += ch;
    } else {
      out += ch;
    }
  }
  if (inString) {
    if (!closeString) return null;
    out += '"';
  }
  return out + stack.reverse().join("");
}

/**
 * A final string that ends `\"}` : the model escaped the quote that closes
 * the last string, so the object never closes. The orchestrator of an agent
 * team (Bonsai 27B) wrote its delegate task this way and sent the same call
 * eleven times (2026-10-22). Nothing valid ends that way, so the escaped
 * quote is the closing one. Null when the input does not end like that.
 */
export function unescapeClosingQuote(input: string): string | null {
  const match = /\\"(\s*[}\]]+\s*)$/.exec(input);
  if (!match) return null;
  return `${input.slice(0, match.index)}"${match[1]}`;
}

/**
 * A key whose quotes around the colon were escaped: `,"reason\":\"Runs…`.
 * Bonsai 27B agents wrote run_command this way in three team runs
 * (2026-10-21); escapeStrayQuotes then took the quote after the command for
 * text and ran `bash test.sh","reason":"Runs…` as the command. Only a key
 * that opens with a bare quote after `{` or `,` is touched, so escaped JSON
 * inside a value (`,\"c\":\"`) stays as it is. Null when there is none.
 */
export function unescapeKeyQuotes(input: string): string | null {
  const pattern = /([{,]\s*")([A-Za-z_][\w-]*)\\":\s*\\"/g;
  if (!pattern.test(input)) return null;
  return input.replace(pattern, '$1$2":"');
}

/**
 * `finished`: the model ended the arguments itself, so a string left open
 * at the end may be closed (closeOpenBrackets)
 */
export function parseJson(input: string, finished = false): unknown | null {
  const repaired = repairJsonStrings(input);
  const candidates = [input, repaired];
  // before escapeStrayQuotes, which would read the escaped key as text
  const keyed = unescapeKeyQuotes(repaired);
  if (keyed !== null) {
    candidates.push(keyed);
    const closed = unescapeClosingQuote(keyed);
    if (closed !== null) candidates.push(closed);
  }
  candidates.push(escapeStrayQuotes(repaired));
  for (const source of [input, repaired]) {
    const unescaped = unescapeClosingQuote(source);
    if (unescaped !== null) candidates.push(unescaped);
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next repair
    }
  }
  for (const candidate of candidates) {
    const closed = closeOpenBrackets(candidate);
    if (closed === null || closed === candidate) continue;
    try {
      return JSON.parse(closed);
    } catch {
      // try the next repair
    }
  }
  for (const candidate of candidates) {
    const trimmed = dropTrailingClosers(candidate);
    if (trimmed === null) continue;
    try {
      return JSON.parse(trimmed);
    } catch {
      // try the next repair
    }
  }
  if (!finished) return null;
  // Not on the stray-quote guesses: escaping a closing quote leaves a
  // string open, and closing it made `{"path": "C:/a.txt",` a path ending
  // in `",`
  for (const candidate of [input, repaired]) {
    const closed = closeOpenBrackets(candidate.trimEnd(), {
      closeString: true,
    });
    if (closed === null) continue;
    try {
      return JSON.parse(closed);
    } catch {
      // try the next repair
    }
  }
  return null;
}

/**
 * Just past the JSON object that starts at `start` (after any whitespace),
 * read with its strings and escapes: the end of `text` when it is not
 * closed, null when what starts there is not an object
 */
export function jsonEnd(text: string, start: number): number | null {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return i + 1;
    } else if (depth === 0 && !/\s/.test(c!)) return null;
  }
  return depth > 0 ? text.length : null;
}
