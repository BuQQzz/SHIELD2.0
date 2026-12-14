/** Calls in SHIELD's XML form: <tool_call><server><tool><arguments> */

import { repairToolCallMarkup } from "./callMarkup";
import {
  normalizeFilesystemArguments,
  normalizeToolNameAndServer,
  parseArguments,
} from "./normalizeArgs";
import { qwenCoderCall, unswallowQwenCalls } from "./qwenCalls";
import type { ToolCallRequest } from "./types";

function parseXmlAttributes(input: string): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  const attrRegex = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null = null;

  while ((match = attrRegex.exec(input)) !== null) {
    const key = match[1];
    if (!key) {
      continue;
    }
    const value = match[2] ?? match[3] ?? "";
    attributes[key] = value;
  }

  return attributes;
}

/**
 * Parse an <arguments> body that holds nested elements instead of JSON:
 *
 *   <arguments>
 *     <path>C:\Users\me\Desktop</path>
 *   </arguments>
 *
 * Returns null when the body has no child elements, so the caller can fall
 * back to JSON parsing.
 */
function parseXmlArgumentElements(
  body: string
): Record<string, unknown> | null {
  const elementRegex = /<([a-zA-Z_][\w-]*)>([\s\S]*?)<\/\1>/g;
  const args: Record<string, unknown> = {};
  let found = false;
  let match: RegExpExecArray | null = null;

  while ((match = elementRegex.exec(body)) !== null) {
    const key = match[1];
    if (!key) continue;
    args[key] = (match[2] ?? "").trim();
    found = true;
  }

  return found ? args : null;
}

export function extractXmlToolCalls(rawContent: string): ToolCallRequest[] {
  const toolCalls: ToolCallRequest[] = [];
  const content = repairToolCallMarkup(unswallowQwenCalls(rawContent));

  const toolCallRegex = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  let match: RegExpExecArray | null = null;

  while ((match = toolCallRegex.exec(content)) !== null) {
    try {
      const toolCallContent = match[1]?.trim();
      if (!toolCallContent) continue;

      // The last <server> before the tool: Bonsai wrote "agents", then
      // "terminal", and the first one sent run_command to the wrong server
      const serverMatch = toolCallContent.match(
        /^[\s\S]*<server>(.*?)<\/server>/
      );
      // Models use <tool> or <name> interchangeably, and <name> may carry a
      // dotted "server.tool" rather than a separate <server> element.
      const toolMatch =
        toolCallContent.match(/<tool>(.*?)<\/tool>/) ??
        toolCallContent.match(/<name>(.*?)<\/name>/);
      // The closing </arguments> is often left out, with the JSON running
      // straight into </tool_call>. Requiring it silently produced `{}`.
      const argsMatch = toolCallContent.match(
        /<arguments>([\s\S]*?)(?:<\/arguments>|$)/
      );

      if (toolMatch?.[1]) {
        const rawName = toolMatch[1].trim();
        const named = normalizeToolNameAndServer(rawName);
        const serverName = serverMatch?.[1]?.trim() || named.serverName;
        const tool = named.tool;

        let args: Record<string, unknown> = {};
        let argumentsError: string | undefined;
        if (argsMatch?.[1]) {
          const body = argsMatch[1].trim();
          // A JSON body is JSON even when a value holds markup: the HTML in
          // a write_file content string was read as <head>/<body> arguments
          // and the path was lost. Nested elements only otherwise.
          const elements = body.startsWith("{")
            ? null
            : parseXmlArgumentElements(body);
          if (elements) {
            args = elements;
          } else {
            // A whole <tool_call> block: the model ended these arguments
            // (a reply cut off inside them is closed only once
            // </arguments> is written, repairToolCallMarkup)
            ({ args, error: argumentsError } = parseArguments(body, true));
          }
        }

        if (tool) {
          args = normalizeFilesystemArguments(serverName, args, tool);

          toolCalls.push({
            serverName,
            tool,
            arguments: args,
            format: "xml",
            ...(argumentsError ? { argumentsError } : {}),
          });
          continue;
        }
      }

      const qwenCall = qwenCoderCall(toolCallContent);
      if (qwenCall) {
        toolCalls.push({
          ...qwenCall,
          arguments: normalizeFilesystemArguments(
            qwenCall.serverName,
            qwenCall.arguments,
            qwenCall.tool
          ),
        });
        continue;
      }

      const shorthandMatch = toolCallContent.match(
        /^<([a-zA-Z_][\w-]*)([^>]*)>([\s\S]*?)<\/\1>$/
      );

      if (shorthandMatch) {
        const toolMatchValue = shorthandMatch[1];
        if (!toolMatchValue) {
          continue;
        }

        const tool = toolMatchValue.trim();
        const rawAttributes = shorthandMatch[2] ?? "";
        const body = shorthandMatch[3] ?? "";

        const args = parseXmlAttributes(rawAttributes);
        if (tool === "write_file") {
          args.content = body;
        }

        const normalizedArgs = normalizeFilesystemArguments(
          "filesystem",
          args,
          tool
        );

        toolCalls.push({
          serverName: "filesystem",
          tool,
          arguments: normalizedArgs,
          format: "xml",
        });
      }
    } catch (error) {
      console.error("[MCPToolHandler] Error parsing XML tool call:", error);
    }
  }

  return toolCalls;
}
