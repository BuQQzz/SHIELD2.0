/** Running one tool call: the page check, the read outline and the hints on its result */

import { resultPayload, type ToolCallRequest } from "../mcpToolHandler";
import type { MCPToolResult } from "@/types/electron";
import { CODE_FILE, outline, PAGE_FILE } from "../../utils/codeOutline";
import type { MCPMessageHandlerProps } from "./toolLoopProps";

import { withPageCheck } from "./pageCheck";
import { withAppendHint, withEditFeedback, withQuoteHint } from "./resultHints";

/** A read of more lines than this, of a code file, is shown in part */
export const READ_LINES_MAX = 300;

/** How many of the lines asked for a big read shows */
const READ_LINES_SHOWN = 200;

const MAX_OUTLINE = 80;

/**
 * A big read of a code file: part of what was asked, an outline of the
 * whole file with line numbers, and how to read a range. In g5 step 17
 * Bonsai 2 read a 1,069-line spend.py 11 times in one turn, in chunks of up
 * to 760 lines; clearing removed each and it read again "to see the full
 * picture", and the step ran out of time. In g7, finding its way by grep -n
 * and short ranges, each look took 4-8 s (2026-11-09). Web pages too: Bonsai
 * 2.5 MTP read its 759-line index.html whole up to 6 times in a request, ~60%
 * of the time went into reading (website test, 2026-12-30).
 */
async function withReadOutline(
  toolCall: ToolCallRequest,
  result: MCPToolResult,
  readFile?: (path: string) => Promise<string | null>
): Promise<MCPToolResult> {
  const { path, head, tail } = toolCall.arguments;
  if (
    !["read_text_file", "read_file"].includes(toolCall.tool) ||
    !result.success ||
    !readFile ||
    typeof path !== "string" ||
    !(CODE_FILE.test(path) || PAGE_FILE.test(path))
  ) {
    return result;
  }
  const shown = resultPayload(result.data);
  const shownLines = shown.replace(/\n$/, "").split("\n");
  if (shownLines.length <= READ_LINES_MAX) return result;
  const file = await readFile(path).catch(() => null);
  if (!file) return result;
  const total = file.replace(/\n$/, "").split("\n").length;
  const fromEnd = typeof tail === "number" && typeof head !== "number";
  // The lines asked for, numbered as in the file
  const askedFirst = fromEnd ? total - shownLines.length + 1 : 1;
  const keep = fromEnd
    ? shownLines.slice(-READ_LINES_SHOWN)
    : shownLines.slice(0, READ_LINES_SHOWN);
  const keptFirst = fromEnd
    ? askedFirst + shownLines.length - keep.length
    : askedFirst;
  const keptLast = keptFirst + keep.length - 1;
  const definitions = outline(file, 1, PAGE_FILE.test(path));
  const listed = definitions
    .slice(0, MAX_OUTLINE)
    .map((d) => `${d.line}: ${d.text}`)
    .join("\n");
  const more =
    definitions.length > MAX_OUTLINE
      ? `\n... and ${definitions.length - MAX_OUTLINE} more`
      : "";
  const name = path.split(/[\\/]/).pop();
  // head and tail together are not a range: the server read the whole file.
  // In g26 step 16 Bonsai 2 sent {head: 346, tail: 80} for lines 346-425,
  // was told it "asked for 833 of them (lines 1-833)", decided the tool
  // ignored it and read the file twice more (2026-11-11)
  const both = typeof head === "number" && typeof tail === "number";
  const meant =
    both && head >= 1 && tail >= 1
      ? ` For lines ${head}-${head + tail - 1}: sed -n '${head},${head + tail - 1}p' ${path}`
      : "";
  const asked = both
    ? `You sent head ${head} and tail ${tail}. read_text_file takes one of them (head: the first N lines, tail: the last N), not a range, so it read the whole file; that fills your context and is cleared soon after, so it is shown in part.${meant}`
    : `You asked for ${shownLines.length} of them (lines ${askedFirst}-${askedFirst + shownLines.length - 1}); a read that size fills your context and is cleared soon after, so it is shown in part.`;
  return {
    ...result,
    data: `${name} has ${total} lines. ${asked}

Lines ${keptFirst}-${keptLast}:
${keep.join("\n")}

Outline of the whole file (line: definition):
${listed}${more}

To see another part, read that range with a command: sed -n 'START,ENDp' ${path}, or grep -n for a name first.`,
  };
}

export async function runToolCall(
  toolCall: ToolCallRequest,
  onToolCallDetected: MCPMessageHandlerProps["onToolCallDetected"],
  readFile?: MCPMessageHandlerProps["readFile"],
  checkedPages?: Set<string>
): Promise<MCPToolResult> {
  try {
    console.log(
      `[MCP] Requesting permission for ${toolCall.serverName}.${toolCall.tool}`
    );

    // Request permission and execute tool
    const result = await onToolCallDetected(toolCall);

    console.log(`[MCP] Tool result:`, result);
    // The call went through but the tool reported a failure (MCP `isError`).
    // Passed on as success, edit_file's "Input validation error" showed as a
    // green row and was wrapped as an ordinary result (2026-09-24).
    if (result.success && (result.data as { isError?: unknown })?.isError) {
      return await withEditFeedback(
        toolCall,
        { success: false, error: resultPayload(result.data) },
        readFile
      );
    }
    return await withPageCheck(
      toolCall,
      await withQuoteHint(
        toolCall,
        await withReadOutline(
          toolCall,
          await withAppendHint(
            toolCall,
            await withEditFeedback(toolCall, result, readFile),
            readFile
          ),
          readFile
        ),
        readFile
      ),
      undefined,
      checkedPages
    );
  } catch (error) {
    console.error("[MCP] Error processing tool call:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown MCP error",
    };
  }
}
