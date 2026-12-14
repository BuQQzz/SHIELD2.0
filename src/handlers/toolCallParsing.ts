/**
 * Tool Call Parsing
 *
 * Parses OpenAI-style and XML-style tool calls into a normalized request shape.
 *
 * The entry point: callers import from here. The work is in toolCalls/:
 * - types: the call's shape and the notes put on one
 * - jsonRepair: reading the almost-JSON models write as arguments
 * - normalizeArgs: a call's name and arguments in the form tools expect
 * - openAiCalls, xmlCalls, qwenCalls: each way a call is written
 * - callMarkup: a model's own markup rewritten into SHIELD's
 * - callDisplay: a reply's text without its calls, final and streaming
 * - unfinishedCalls: calls cut off, or that nothing can be read from
 */

import { fromBashCall } from "../config/bashTool";
import { extractOpenAIToolCalls } from "./toolCalls/openAiCalls";
import {
  hasUnsupportedNativeToolCall,
  type ExtractToolCallOptions,
  type ToolCallRequest,
} from "./toolCalls/types";
import { extractXmlToolCalls } from "./toolCalls/xmlCalls";

export {
  COPIED_NOTE_ERROR_PREFIX,
  CUT_OFF_ERROR_PREFIX,
  hasUnsupportedNativeToolCall,
  UNREADABLE_ERROR_PREFIX,
  UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE,
  type ExtractToolCallOptions,
  type ToolCallRequest,
} from "./toolCalls/types";
export {
  closeOpenBrackets,
  dropTrailingClosers,
  escapeStrayQuotes,
  repairJsonStrings,
  unescapeClosingQuote,
  unescapeKeyQuotes,
} from "./toolCalls/jsonRepair";
export {
  normaliseCallMarkup,
  repairToolCallMarkup,
} from "./toolCalls/callMarkup";
export {
  splitLeakedQwenCalls,
  unswallowQwenCalls,
} from "./toolCalls/qwenCalls";
export {
  streamingToolCallPreview,
  stripToolCallMarkup,
} from "./toolCalls/callDisplay";
export {
  closeFinishedCall,
  cutOffToolCall,
  unreadableToolCall,
} from "./toolCalls/unfinishedCalls";

function deduplicateToolCalls(toolCalls: ToolCallRequest[]): ToolCallRequest[] {
  const seen = new Set<string>();

  return toolCalls.filter((toolCall) => {
    const key = `${toolCall.serverName}:${toolCall.tool}:${JSON.stringify(toolCall.arguments)}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function extractToolCalls(
  content: string,
  options: ExtractToolCallOptions = {}
): ToolCallRequest[] {
  // A reply that mixes native Gemma markers with XML must not run its XML
  // calls while leaving the native request unhandled.
  if (hasUnsupportedNativeToolCall(content)) return [];
  // No logging here: the UI calls this while rendering, i.e. on every
  // streamed token. processMCPToolCalls logs the calls it actually runs.
  const enableOpenAIToolCalls = options.enableOpenAIToolCalls ?? true;
  const enableXmlToolCalls = options.enableXmlToolCalls ?? true;

  const openAIToolCalls = enableOpenAIToolCalls
    ? extractOpenAIToolCalls(content)
    : [];
  const xmlToolCalls = enableXmlToolCalls ? extractXmlToolCalls(content) : [];
  // A hosted model's bash call is run_command to the rest of SHIELD
  // (config/bashTool.ts)
  return deduplicateToolCalls([...openAIToolCalls, ...xmlToolCalls]).map(
    fromBashCall
  );
}
