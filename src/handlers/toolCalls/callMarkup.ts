/** Call markup in a model's own dialect, rewritten into SHIELD's one form */

import { normaliseDsml, splitToolCallName } from "../dsml";

/**
 * Wrap call bodies that have no <tool_call> tags at all.
 *
 * Qwen2.5 sometimes writes the body alone inside a ```markdown fence
 * (agent benchmark, 2026-09-22). Only the full body shape is matched - a
 * <tool> element followed by a closed <arguments> element, optionally
 * preceded by <server> - so prose that mentions a tag is left alone.
 */
export const BARE_CALL_BODY =
  /(?:<server>[^<]*<\/server>\s*)?<tool>[^<]+<\/tool>\s*<arguments>[\s\S]*?<\/arguments>/g;

function wrapBareCallBodies(text: string): string {
  if (text.includes("<tool_call>")) return text;
  return text.replace(
    BARE_CALL_BODY,
    (body) => `<tool_call>\n${body}\n</tool_call>`
  );
}

/**
 * A reply that stops right after a whole call body, without `</tool_call>`
 * (a reviewer on Bonsai 27B did, 2026-10-21), never ran its call. Close it
 * when the tool and its arguments are both complete; a call cut off inside
 * its arguments is left to `cutOffToolCall`.
 */
const UNCLOSED_CALL =
  /<tool_call>(?:(?!<tool_call>)[\s\S])*?<tool>[^<]+<\/tool>\s*<arguments>[\s\S]*?<\/arguments>\s*$/;

function closeUnfinishedCall(text: string): string {
  return UNCLOSED_CALL.test(text) ? `${text.trimEnd()}\n</tool_call>` : text;
}

/**
 * `</tool>` for `</tool_call>` right after the arguments: Bonsai 27B closed
 * a write_file this way (2026-10-28), and it was taken for a reply cut off
 * at the length limit, 241 tokens in
 */
export const TOOL_FOR_TOOL_CALL = /(<\/arguments>\s*)<\/tool>(?!_)/g;

/**
 * Rewrite the call markup a model writes in its own dialect into the one
 * SHIELD reads, so running, showing and previewing a call all see a single
 * shape. On top of DeepSeek's DSML (dsml.ts), a hosted model wrote these
 * variants in one session (deepseek-v4.1-flash-1017, 2026-10-29):
 *
 *   <tool_call name="write_file">      - the tool as an attribute on the
 *     <arguments>{...}                   opener, with no <server>/<tool>
 *                                        elements. The call parsed to
 *                                        nothing, so its whole JSON body was
 *                                        shown to the user as text.
 *   <tool>run_command</arguments>      - </arguments> (or </tool_call>)
 *     <arguments>{...}</arguments>       written where </tool> belongs. The
 *                                        call closed before its arguments,
 *                                        which were then discarded.
 */
export function normaliseCallMarkup(content: string): string {
  return (
    normaliseDsml(content)
      .replace(/(<tool>[^<\n]+)<\/arguments>(\s*<arguments>)/g, "$1</tool>$2")
      .replace(/(<tool>[^<\n]+)<\/tool_call>(\s*<arguments>)/g, "$1</tool>$2")
      // The <tool> tags left out altogether, leaving the bare name before the
      // closer: `<server>terminal</server>\n<run_command</tool_call>` then the
      // arguments. The name is read as the tool.
      .replace(
        /(<tool_call>\s*(?:<server>[^<]*<\/server>\s*)?)<([A-Za-z_][\w.-]*)<\/tool_call>(\s*<arguments>)/g,
        "$1<tool>$2</tool>$3"
      )
      .replace(
        /<tool_call\s+name\s*=\s*"([^"]+)"\s*>/g,
        (_whole, name: string) => {
          const { server, tool } = splitToolCallName(name.trim());
          return tool
            ? `<tool_call>\n<server>${server}</server>\n<tool>${tool}</tool>\n`
            : "<tool_call>";
        }
      )
  );
}

/**
 * Put back a missing <tool_call> opener.
 *
 * Models routinely emit the call body and the closing tag without the opener,
 * especially after a few turns of conversation. The strict regex then matches
 * nothing, so the call silently never runs and the user sees raw XML sitting
 * in the chat with no effect. Repairing the markup here keeps that variance
 * out of the rest of the pipeline.
 */
export function repairToolCallMarkup(content: string): string {
  const CLOSE = "</tool_call>";
  const OPEN = "<tool_call>";

  let output = "";
  // The model's own dialects first, so one canonical shape is repaired
  let rest = normaliseCallMarkup(content).replace(
    TOOL_FOR_TOOL_CALL,
    `$1${CLOSE}`
  );

  for (;;) {
    const closeIndex = rest.indexOf(CLOSE);
    if (closeIndex === -1) {
      output += closeUnfinishedCall(wrapBareCallBodies(rest));
      break;
    }

    const segment = rest.slice(0, closeIndex);
    rest = rest.slice(closeIndex + CLOSE.length);

    if (segment.includes(OPEN)) {
      // Already well formed
      output += segment + CLOSE;
      continue;
    }

    // The body sits immediately before the closing tag, and starts at
    // <server> when there is one - <tool> comes after it, so picking the
    // later index would cut the server name off the front of the call.
    const serverIndex = segment.lastIndexOf("<server>");
    const toolIndex = segment.lastIndexOf("<tool>");
    const bodyStart = serverIndex !== -1 ? serverIndex : toolIndex;

    if (bodyStart === -1) {
      // A stray closing tag with no body - drop the tag, keep the text
      output += segment;
      continue;
    }

    output +=
      segment.slice(0, bodyStart) + OPEN + segment.slice(bodyStart) + CLOSE;
  }

  return output;
}
