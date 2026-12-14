/** The tool call put to the user in the permission bar */

import { isDeletionTool, isMutatingTool } from "@/config/toolClassification";
import type { PromptWarning } from "@/config/commandWarnings";
import type { ToolCallRequest } from "@/handlers/mcpToolHandler";
import { changePreview, type ChangePreview } from "@/utils/changePreview";
import { proposedText } from "./callChecks";

/** A tool call waiting on the user */
export interface PendingToolRequest {
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  /** True when the call can change something on disk */
  isMutating: boolean;
  /** For write_file, the content that would be written */
  previewContent?: string;
  /** The path the call targets, when it has one */
  targetPath?: string;
  /** Deletes (to the Recycle Bin): shown in red, never "Allow always" */
  isDestructive?: boolean;
  /** For move_file: where the file ends up */
  destinationPath?: string;
  /** For the web tools: the search query or page address that leaves the PC */
  webTarget?: string;
  /** For run_command: the exact command, shown in full; never "Allow for session" */
  command?: string;
  /** For run_command: the model's one-sentence account of what it does */
  commandReason?: string;
  /** SHIELD's own warnings: outside the project, or rarely needed */
  warnings?: PromptWarning[];
  /** Scripts the command runs that the model wrote or edited itself */
  modelScripts?: { path: string; content?: string }[];
  /** A write or edit of AGENTS.md: asked every time, never "for session" */
  instructionsFile?: boolean;
  /** The text a write or edit would put in the file, to read first */
  proposed?: string;
  /** The team member asking (coder, tester, reviewer), when one is */
  agent?: string;
  /** What an edit or a write would do to the file, to read before approving */
  change?: ChangePreview;
}

/** What the permission bar shows for `toolCall` */
export function pendingRequestFor(
  toolCall: ToolCallRequest,
  {
    command,
    reason,
    warnings,
    modelScripts,
    writesInstructions,
    agent,
  }: {
    command: string | undefined;
    reason: string;
    warnings: PromptWarning[];
    modelScripts: PendingToolRequest["modelScripts"];
    writesInstructions: boolean;
    agent: string | undefined;
  }
): PendingToolRequest {
  return {
    serverName: toolCall.serverName,
    toolName: toolCall.tool,
    arguments: toolCall.arguments,
    isMutating: isMutatingTool({ name: toolCall.tool }),
    previewContent:
      typeof toolCall.arguments.content === "string"
        ? toolCall.arguments.content
        : undefined,
    targetPath:
      typeof toolCall.arguments.path === "string"
        ? toolCall.arguments.path
        : typeof toolCall.arguments.source === "string"
          ? toolCall.arguments.source
          : undefined,
    destinationPath:
      typeof toolCall.arguments.destination === "string"
        ? toolCall.arguments.destination
        : undefined,
    isDestructive: isDeletionTool({ name: toolCall.tool }),
    webTarget:
      typeof toolCall.arguments.query === "string"
        ? toolCall.arguments.query
        : typeof toolCall.arguments.url === "string"
          ? toolCall.arguments.url
          : undefined,
    command,
    commandReason: command !== undefined ? reason : undefined,
    warnings: warnings.length ? warnings : undefined,
    modelScripts: modelScripts?.length ? modelScripts : undefined,
    instructionsFile: writesInstructions || undefined,
    proposed: writesInstructions
      ? proposedText(toolCall.tool, toolCall.arguments)
      : undefined,
    agent,
    change: changePreview(toolCall.tool, toolCall.arguments) ?? undefined,
  };
}
