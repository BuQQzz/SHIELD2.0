import { stripToolCallMarkup } from "@/handlers/mcpToolHandler";
import { streamingToolCallPreview } from "@/handlers/toolCallParsing";

/**
 * A message's text as shown, without tool call markup, and the tool call
 * still being written while it streams (null when there is none)
 */
export function displayContent(
  role: "user" | "assistant",
  rawContent: string,
  isStreaming: boolean | undefined
): {
  content: string;
  pendingTool: string | null;
  pendingTarget: string | undefined;
} {
  if (role !== "assistant")
    return {
      content: rawContent,
      pendingTool: null,
      pendingTarget: undefined,
    };
  if (isStreaming) {
    const preview = streamingToolCallPreview(rawContent);
    return {
      content: preview.text,
      pendingTool: preview.pendingTool,
      pendingTarget: preview.pendingTarget,
    };
  }
  return {
    content: stripToolCallMarkup(rawContent),
    pendingTool: null,
    pendingTarget: undefined,
  };
}
