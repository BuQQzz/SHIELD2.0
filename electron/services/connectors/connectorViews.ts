/** Connectors as the Plugins page and the model see them */

import {
  connectorToolName,
  isValidToolName,
  toolTokens,
  type ConnectorConfig,
  type ConnectorState,
  type ConnectorSummary,
} from "../../../src/config/connectors.js";

import type { ConnectorSecrets } from "./ConnectorStore.js";
import type { RawTool } from "./connectorClients.js";

/**
 * Read-only only for catalog services, which SHIELD checked: a server added
 * by hand could call any tool read-only
 */
export function isReadOnly(config: ConnectorConfig, tool: RawTool): boolean {
  return Boolean(config.catalogId) && tool.annotations?.readOnlyHint === true;
}

/** A connector as the Plugins page shows it */
export function summaryOf(
  config: ConnectorConfig,
  runtime:
    { state: ConnectorState; error?: string; tools: RawTool[] } | undefined,
  secrets: ConnectorSecrets
): ConnectorSummary {
  const disabled = new Set(config.disabledTools);
  const tools = runtime?.tools ?? [];
  return {
    ...config,
    state: config.enabled ? (runtime?.state ?? "off") : "off",
    ...(runtime?.error ? { error: runtime.error } : {}),
    hasCredentials: Boolean(
      secrets.token || secrets.oauth?.tokens || secrets.env
    ),
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      readOnly: isReadOnly(config, tool),
    })),
    toolTokens: tools
      .filter((tool) => !disabled.has(tool.name))
      .reduce((sum, tool) => sum + toolTokens(tool), 0),
  };
}

/** A connector's enabled tools, as the model is offered them */
export function offeredTools(
  id: string,
  config: ConnectorConfig,
  tools: RawTool[]
): RawTool[] {
  const disabled = new Set(config.disabledTools);
  return tools
    .filter((tool) => !disabled.has(tool.name))
    .map((tool) => {
      const name = connectorToolName(id, tool.name);
      const readOnly = isReadOnly(config, tool);
      return {
        name,
        description: `[${config.name}] ${tool.description ?? ""}`.trim(),
        inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
        ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
      };
    })
    .filter((tool) => isValidToolName(tool.name));
}
