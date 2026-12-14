/** The shape every tool call is read into, and the notes put on one */

export interface ToolCallRequest {
  serverName: string;
  tool: string;
  arguments: Record<string, unknown>;
  callId?: string;
  format?: "xml" | "openai";
  /**
   * Set when the model supplied arguments that could not be parsed. The call
   * must not run: executing it with `{}` makes the tool report a missing
   * parameter and hides the real problem from the model.
   */
  argumentsError?: string;
}

/** Set on the stand-in for a call the reply ended in the middle of */
export const CUT_OFF_ERROR_PREFIX = "The tool call was cut off";
export const UNREADABLE_ERROR_PREFIX = "The tool call could not be read";
export const COPIED_NOTE_ERROR_PREFIX =
  "The tool call copied one of SHIELD's notes";

/** Gemma 4's native tool markers are not part of SHIELD's XML tool protocol. */
export const UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE =
  "SHIELD could not run this tool request because the model used an unsupported native tool-call format. No tool call from this reply was executed.";

export function hasUnsupportedNativeToolCall(content: string): boolean {
  return /<\|tool_call>|<tool_call\|>/.test(content);
}

export interface ExtractToolCallOptions {
  enableOpenAIToolCalls?: boolean;
  enableXmlToolCalls?: boolean;
}

export interface ToolCallJsonObject {
  id?: string;
  function?: {
    name?: string;
    arguments?: unknown;
  };
  name?: string;
  arguments?: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
