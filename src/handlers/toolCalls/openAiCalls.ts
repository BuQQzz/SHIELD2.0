/** Calls written as OpenAI-style JSON, fenced or bare */

import { parseJson } from "./jsonRepair";
import {
  normalizeFilesystemArguments,
  normalizeToolNameAndServer,
  parseArguments,
} from "./normalizeArgs";
import {
  isRecord,
  type ToolCallJsonObject,
  type ToolCallRequest,
} from "./types";

function parseOpenAIToolCall(item: ToolCallJsonObject): ToolCallRequest | null {
  const name = item.function?.name ?? item.name;
  if (!name || typeof name !== "string") {
    return null;
  }

  const { args, error } = parseArguments(
    item.function?.arguments ?? item.arguments
  );
  const { serverName, tool } = normalizeToolNameAndServer(name);
  if (!tool) {
    return null;
  }

  const normalizedArgs = normalizeFilesystemArguments(serverName, args, tool);

  return {
    serverName,
    tool,
    arguments: normalizedArgs,
    callId: item.id,
    format: "openai",
    ...(error ? { argumentsError: error } : {}),
  };
}

/**
 * Whether a JSON object is shaped like a tool call rather than ordinary data.
 *
 * Models routinely quote JSON in their answers (a config file, package.json).
 * Treating every object with a "name" key as a call ran a phantom tool named
 * after the data, e.g. `orchid` from `{"name": "orchid", "port": 48213}`.
 * Outside an explicit tool_calls array, a call must be wrapped in `function`
 * or carry `arguments` next to `name`.
 */
function isCallShaped(item: ToolCallJsonObject, inToolCalls: boolean): boolean {
  if (isRecord(item.function)) return true;
  return inToolCalls || "arguments" in item;
}

export function extractOpenAIToolCallsFromPayload(
  payload: unknown,
  inToolCalls = false
): ToolCallRequest[] {
  if (Array.isArray(payload)) {
    return payload
      .map((item) =>
        isRecord(item) && isCallShaped(item, inToolCalls)
          ? parseOpenAIToolCall(item)
          : null
      )
      .filter((toolCall): toolCall is ToolCallRequest => toolCall !== null);
  }

  if (!isRecord(payload)) {
    return [];
  }

  const toolCalls = payload.tool_calls;
  if (Array.isArray(toolCalls)) {
    return extractOpenAIToolCallsFromPayload(toolCalls, true);
  }

  if (!isCallShaped(payload, false)) {
    return [];
  }
  const parsed = parseOpenAIToolCall(payload);
  return parsed ? [parsed] : [];
}

export function extractOpenAIToolCalls(content: string): ToolCallRequest[] {
  const toolCalls: ToolCallRequest[] = [];
  const candidates: string[] = [];

  const jsonCodeBlockRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let jsonBlockMatch: RegExpExecArray | null = null;

  while ((jsonBlockMatch = jsonCodeBlockRegex.exec(content)) !== null) {
    const jsonBlock = jsonBlockMatch[1]?.trim();
    if (jsonBlock) {
      candidates.push(jsonBlock);
    }
  }

  const trimmedContent = content.trim();
  if (trimmedContent.startsWith("{") || trimmedContent.startsWith("[")) {
    candidates.push(trimmedContent);
  }

  // JSON in a <function_calls> element: Qwen3.8 IQ1_M with thinking off
  // wrote a write_file this way instead of its own format (2026-11-05)
  for (const [, inner] of content.matchAll(
    /<function_calls>\s*([\s\S]*?)\s*(?:<\/function_calls>|$)/g
  )) {
    if (inner) candidates.push(inner);
  }

  for (const candidate of candidates) {
    const parsedCandidate = parseJson(candidate);
    if (parsedCandidate === null) {
      continue;
    }

    const parsedToolCalls = extractOpenAIToolCallsFromPayload(parsedCandidate);
    if (parsedToolCalls.length > 0) {
      toolCalls.push(...parsedToolCalls);
    }
  }

  return toolCalls;
}

/** Completed JSON calls are not unfinished calls, even without an XML closer. */
export function withoutCompleteOpenAICalls(content: string): string {
  return content.replace(
    /```(?:json)?\s*([\s\S]*?)```/gi,
    (block: string, payload: string) =>
      extractOpenAIToolCallsFromPayload(parseJson(payload)).length > 0
        ? ""
        : block
  );
}
