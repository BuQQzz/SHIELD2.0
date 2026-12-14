/** Old tool calls and results with their long parts removed */

import { extractToolCalls } from "../../handlers/toolCallParsing.js";
import { outline } from "../../utils/codeOutline.js";
import {
  KEEP_BELOW,
  LONG_STRING,
  REMOVED_MARK,
  chars,
  stripRemovalNotes,
} from "./removalNotes.js";

/** The call's arguments without long strings, and how much was dropped */
function dropLongStrings(value: unknown): { value: unknown; dropped: number } {
  if (Array.isArray(value)) {
    let dropped = 0;
    const items = value
      .filter((item) => {
        const long = typeof item === "string" && item.length > LONG_STRING;
        if (long) dropped += item.length;
        return !long;
      })
      .map((item) => {
        const inner = dropLongStrings(item);
        dropped += inner.dropped;
        return inner.value;
      });
    return { value: items, dropped };
  }
  if (value && typeof value === "object") {
    let dropped = 0;
    const kept: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "string" && item.length > LONG_STRING) {
        dropped += item.length;
        continue;
      }
      const inner = dropLongStrings(item);
      dropped += inner.dropped;
      kept[key] = inner.value;
    }
    return { value: kept, dropped };
  }
  return { value, dropped: 0 };
}

function compactCall(block: string): { block: string; dropped: number } {
  if (block.length < KEEP_BELOW) return { block, dropped: 0 };
  const [call] = extractToolCalls(block);
  if (!call || call.argumentsError) {
    // Unreadable anyway; keep the frame, drop the bulk
    return {
      block: block.replace(
        /<arguments>[\s\S]*?(<\/arguments>|(?=<\/tool_call>))/,
        () => "<arguments>{}</arguments>"
      ),
      dropped: block.length,
    };
  }
  const { value, dropped } = dropLongStrings(call.arguments);
  return {
    block: [
      "<tool_call>",
      `<server>${call.serverName}</server>`,
      `<tool>${call.tool}</tool>`,
      `<arguments>${JSON.stringify(value)}</arguments>`,
      "</tool_call>",
    ].join("\n"),
    dropped,
  };
}

export function compactAssistant(content: string): {
  content: string;
  removed: number;
  unfinished: number;
} {
  let removed = 0;
  let unfinished = 0;
  let out = stripRemovalNotes(content).replace(
    /<tool_call>[\s\S]*?<\/tool_call>/g,
    (block: string) => {
      const compacted = compactCall(block);
      removed += compacted.dropped;
      return compacted.block;
    }
  );

  // A call the reply was cut off in the middle of (it never ran)
  const CLOSE = "</tool_call>";
  const lastClose = out.lastIndexOf(CLOSE);
  const openAfter = out.indexOf(
    "<tool_call>",
    lastClose === -1 ? 0 : lastClose + CLOSE.length
  );
  if (openAfter !== -1 && out.length - openAfter > KEEP_BELOW) {
    unfinished = out.length - openAfter;
    out = out.slice(0, openAfter).trimEnd();
  }
  return { content: out, removed, unfinished };
}

const MAX_DEFINITIONS = 60;

/**
 * The definitions a cleared read showed, so the model knows what is in the
 * file without reading it all again. In g5 step 17 Bonsai 2 read a
 * 1,069-line spend.py 11 times in one turn, in chunks of up to 760 lines:
 * each time a read was cleared it read the file again "to see the full
 * picture", about 15 of the turn's 25 minutes. Once it used grep -n and
 * short ranges, each look took 4-8 s (2026-11-09).
 */
function definitionsIn(body: string): string[] {
  const found = outline(body).map((d) => d.text);
  return found.length >= 3 ? found : [];
}

/** A result SHIELD has cleared already: clearing it again only rewrites it */
export function isCleared(body: string): boolean {
  return body.trimStart().startsWith(`[SHIELD ${REMOVED_MARK}`);
}

export function compactResults(content: string): string {
  return content.replace(
    /<result>([\s\S]*?)<\/result>/g,
    (whole: string, body: string) => {
      if (body.length < KEEP_BELOW) return whole;
      // Cleared already: a note with definitions can pass KEEP_BELOW, and
      // clearing it again rewrote it ("this result, 4,537 characters" of
      // the note, definitions read from the note's own list). In g33 every
      // later clearing changed 21-25 early results for ~45 characters, and
      // the server re-read the prompt from the first of them: "cleared 2
      // characters", then 6,865 tokens read again (2026-11-12)
      if (isCleared(body)) return whole;
      const note = `[SHIELD ${REMOVED_MARK}: this result, ${chars(body.length)}. It is not the file's content. Run the tool again if you need it.]`;
      const definitions = definitionsIn(body);
      if (definitions.length === 0) return `<result>\n${note}\n</result>`;
      const shown = definitions.slice(0, MAX_DEFINITIONS);
      const more =
        definitions.length > shown.length
          ? `\n... and ${definitions.length - shown.length} more`
          : "";
      return `<result>\n${note}\nIt showed these definitions (grep -n for one to find its lines, then read just that range):\n${shown.join("\n")}${more}\n</result>`;
    }
  );
}
