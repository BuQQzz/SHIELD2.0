/** Hints added to a tool result: missed edits, empty diffs, appends, unclosed quotes */

import { resultPayload, type ToolCallRequest } from "../mcpToolHandler";
import type { MCPToolResult } from "@/types/electron";
import { closestLines } from "../../utils/closestLines";

/**
 * The server says only "Could not find exact match for edit". Qwen3-Coder
 * had built oldText from memory - once from a different file, once a whole
 * 9k-character file 11 characters off - and did not know what to change.
 */
const EDIT_MISS_HINT =
  "\n\nThe oldText must be copied exactly from the file as it is now. Read the file with read_text_file first, then send an edit whose oldText is only the few lines you are changing. To replace the whole file, use write_file instead.";

// The filesystem server normalizes line endings before diffing. An edit can
// match and succeed while returning only a diff header, with no text changes.
const EMPTY_EDIT_DIFF =
  /^(`{3,})diff\r?\nIndex: [^\r\n]+\r?\n=+\r?\n--- [^\r\n]+\toriginal\r?\n\+\+\+ [^\r\n]+\tmodified\r?\n\1\s*$/;

/** Most missed edits in one call given the file's closest lines */
const MAX_HINTED_EDITS = 3;

/** For each oldText not in the file: the lines nearest to it, or that there are none */
async function closestLinesHint(
  toolCall: ToolCallRequest,
  readFile: (path: string) => Promise<string | null>
): Promise<string> {
  const { path, edits } = toolCall.arguments;
  if (typeof path !== "string" || !Array.isArray(edits)) return "";
  const content = await readFile(path).catch(() => null);
  if (content === null) return "";
  const missed = edits
    .map((edit) => (edit as { oldText?: unknown })?.oldText)
    .filter(
      (oldText): oldText is string =>
        typeof oldText === "string" && !content.includes(oldText)
    )
    .slice(0, MAX_HINTED_EDITS);
  return missed
    .map((oldText) => {
      const found = closestLines(content, oldText);
      const first = oldText.trim().split("\n")[0]!.slice(0, 80);
      return found
        ? `\n\nThe closest text in the file to the oldText starting "${first}" is at line ${found.line}. Copy oldText from it character for character:\nBEGIN\n${found.text}\nEND`
        : `\n\nNothing in the file is close to the oldText starting "${first}": that text is not in the file. Edit a part of the file that is there.`;
    })
    .join("");
}

export async function withEditFeedback(
  toolCall: ToolCallRequest,
  result: MCPToolResult,
  readFile?: (path: string) => Promise<string | null>
): Promise<MCPToolResult> {
  if (toolCall.tool !== "edit_file") return result;
  if (
    toolCall.serverName === "filesystem" &&
    result.success &&
    EMPTY_EDIT_DIFF.test(resultPayload(result.data))
  ) {
    return {
      ...result,
      data: "The edit made no text changes.",
      changed: false,
    };
  }
  if (
    !result.success &&
    /could not find exact match/i.test(result.error ?? "")
  ) {
    const closest = readFile ? await closestLinesHint(toolCall, readFile) : "";
    return { ...result, error: `${result.error}${EDIT_MISS_HINT}${closest}` };
  }
  return result;
}

/**
 * After append_file on a Python script: a note when the added text lands
 * below the script's `if __name__ == "__main__":` block, where it is only
 * defined after main() has run. Bonsai 2 appended an export helper there and
 * spent 11 minutes on stale caches and shadowed modules before looking at
 * the end of the file (2026-11-09)
 */
export async function withAppendHint(
  toolCall: ToolCallRequest,
  result: MCPToolResult,
  readFile?: (path: string) => Promise<string | null>
): Promise<MCPToolResult> {
  const { path, content } = toolCall.arguments;
  if (
    toolCall.tool !== "append_file" ||
    !result.success ||
    !readFile ||
    typeof path !== "string" ||
    !/\.pyw?$/i.test(path) ||
    typeof content !== "string" ||
    !content.trim()
  ) {
    return result;
  }
  const file = await readFile(path).catch(() => null);
  if (!file) return result;
  const added = file.lastIndexOf(content.trim().slice(0, 200));
  const guard = /^if\s+__name__\s*==\s*["']__main__["']\s*:/gm;
  let line = 0;
  for (const match of file.matchAll(guard)) {
    if (added >= 0 && match.index < added) {
      line = file.slice(0, match.index).split("\n").length;
    }
  }
  if (!line) return result;
  const name = path.split(/[\\/]/).pop();
  return {
    ...result,
    data: `${resultPayload(result.data)}\n\nNote: the text was added after the \`if __name__ == "__main__":\` block at line ${line} of ${name}. Run as a script, that block runs before anything below it is defined, so what you added does not exist yet when main() runs. Move the block to the end of the file.`,
  };
}

/** Where each \"\"\" or \'\'\' in `text` starts that is left open, in order */
function unclosedTripleQuotes(text: string): number[] {
  const open: number[] = [];
  let inside: { quote: string; at: number } | null = null;
  const re = /"""|'''/g;
  for (const match of text.matchAll(re)) {
    if (!inside) inside = { quote: match[0], at: match.index };
    else if (match[0] === inside.quote) inside = null;
  }
  if (inside) open.push(inside.at);
  return open;
}

const tripleQuotes = (text: string) => (text.match(/"""|'''/g) ?? []).length;

/**
 * After a change to a Python file: a note when the new text opens a
 * triple-quoted string it never closes. Bonsai 2 closed a new docstring
 * with " instead of """; Python reported an unterminated string 60 lines
 * further down, and the model spent about 10 requests on hexdumps and the
 * tokenizer before finding it (g13 step 14, 2026-11-09). The same model
 * copied """ as "" in edits five times in g12. An odd count of triple
 * quotes in what an edit adds (against what it replaces) is that mistake.
 */
export async function withQuoteHint(
  toolCall: ToolCallRequest,
  result: MCPToolResult,
  readFile?: (path: string) => Promise<string | null>
): Promise<MCPToolResult> {
  const { path } = toolCall.arguments;
  if (!result.success || typeof path !== "string" || !/\.pyw?$/i.test(path)) {
    return result;
  }
  const added: string[] = [];
  if (
    toolCall.tool === "edit_file" &&
    Array.isArray(toolCall.arguments.edits)
  ) {
    for (const raw of toolCall.arguments.edits) {
      const edit = raw as { oldText?: unknown; newText?: unknown };
      if (typeof edit?.newText !== "string") continue;
      const before =
        typeof edit.oldText === "string" ? tripleQuotes(edit.oldText) : 0;
      if ((tripleQuotes(edit.newText) - before) % 2 !== 0)
        added.push(edit.newText);
    }
  } else if (
    ["write_file", "append_file"].includes(toolCall.tool) &&
    typeof toolCall.arguments.content === "string" &&
    tripleQuotes(toolCall.arguments.content) % 2 !== 0
  ) {
    added.push(toolCall.arguments.content);
  }
  if (added.length === 0) return result;
  const file = readFile ? await readFile(path).catch(() => null) : null;
  const name = path.split(/[\\/]/).pop();
  const notes = added.map((text) => {
    const at = unclosedTripleQuotes(text)[0];
    const opener = at === undefined ? text : text.slice(at);
    const first = opener.split("\n")[0]!.trim().slice(0, 80);
    const where = file?.indexOf(text) ?? -1;
    const line =
      where >= 0 && at !== undefined
        ? ` at line ${file!.slice(0, where + at).split("\n").length}`
        : "";
    return `Note: the text you added to ${name} opens a triple-quoted string${line} ("${first}") that it does not close - a docstring ending in " or "" instead of """, for example. Python will report an unterminated string further down, where it is not. Close it in that text.`;
  });
  return {
    ...result,
    data: `${resultPayload(result.data)}\n\n${notes.join("\n")}`,
  };
}
