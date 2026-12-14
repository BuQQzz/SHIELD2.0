/** A model's tool call made ready to run: checked, routed and cleaned */

import {
  argumentsForSchema,
  cleanPaths,
  joinSplitEdits,
  oneReadRange,
} from "@/utils/schemaArguments";
import { unavailableToolMessage } from "@/config/toolClassification";
import { FILESYSTEM_TOOLS } from "@/types/settings";
import { RUN_COMMAND_TOOL_NAME } from "@/config/commandSafety";
import { useConversationStore } from "@/stores/conversation-store";
import type { ToolCallRequest } from "@/handlers/mcpToolHandler";
import type { MCPToolResult } from "@/types/electron";
import type { ToolPolicy } from "@/hooks/useToolPolicy";
import { REMOVAL_NOTE_WRITE, writesRemovalNote } from "./callChecks";

/** SHIELD's web tools; known, so a call with web search off says "turned off" */
const WEB_TOOL_NAMES = ["web_search", "fetch_page"];

/**
 * The call as it will run, or why it is refused: a tool the policy does not
 * allow, or a removal note written as file content
 */
export function prepareCall(
  request: ToolCallRequest,
  policy: ToolPolicy,
  agent: string | undefined
): { toolCall: ToolCallRequest } | { refused: MCPToolResult } {
  if (!policy.allows(request.tool)) {
    return {
      refused: {
        success: false,
        error: unavailableToolMessage(
          request.tool,
          [...FILESYSTEM_TOOLS, ...WEB_TOOL_NAMES],
          policy.advertisedTools.map((tool) => tool.name)
        ),
      },
    };
  }

  // Models write bare tool names, which the parser files under
  // "filesystem"; send the call to the server that has the tool
  const advertised = policy.advertisedTools.find(
    (tool) => tool.name === request.tool
  );
  const cleaned = oneReadRange(
    request.tool,
    joinSplitEdits(
      request.tool,
      cleanPaths(argumentsForSchema(request.arguments, advertised?.inputSchema))
    )
  );
  const toolCall = {
    ...request,
    serverName: advertised?.serverName ?? request.serverName,
    // The chat's own shell, which keeps its folder and variables
    // between commands (electron/services/terminalTool.ts). Set here,
    // after the model's arguments are cleaned, so a model cannot pick
    // another chat's shell
    arguments:
      request.tool === RUN_COMMAND_TOOL_NAME
        ? {
            ...cleaned,
            shell_session: `${useConversationStore.getState().currentConversation?.id ?? "none"}:${agent ?? "main"}`,
          }
        : cleaned,
  };

  // A removal note is never file content
  if (writesRemovalNote(toolCall.tool, toolCall.arguments)) {
    return { refused: { success: false, error: REMOVAL_NOTE_WRITE } };
  }

  return { toolCall };
}
