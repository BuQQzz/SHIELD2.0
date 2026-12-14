/**
 * System Prompts Configuration
 *
 * Model-specific and capability-based system prompts for SHIELD 2.0
 * Based on modern prompting techniques: ReAct, Chain-of-Thought, Function Calling
 */

import type {
  SystemPromptConfig,
  ModelFamily,
  PromptCapability,
  BuiltPrompt,
} from "../types/prompts";
import { isMutatingTool } from "./toolClassification";
import { MODEL_CATALOG } from "./models";
import { promptFamilyOf } from "./modelProfile";
import {
  BASE_PROMPT,
  CHART_PROMPT,
  CODE_GENERATION_PROMPT,
  MINIMAL_PROMPT,
  MODEL_FAMILY_PROMPTS,
  REASONING_PROMPT,
  STRUCTURED_OUTPUT_PROMPT,
  TOOL_CALLING_PROMPT,
  WEB_SEARCH_PROMPT,
} from "./prompts/basePrompts";
import {
  generateMCPToolPrompt,
  generateNativeToolPrompt,
} from "./prompts/toolPrompts";
import { generatePlanModePrompt } from "./prompts/planModePrompt";

export * from "./prompts/basePrompts";
export { ANSWER_STYLE, SEE_IT_THROUGH } from "./prompts/promptRules";
export * from "./prompts/toolPrompts";
export * from "./prompts/planModePrompt";

// =============================================================================
// PROMPT BUILDER - Assembles the final system prompt
// =============================================================================

/**
 * Today's date for the model. Without it Bonsai 2 27B took the year to be
 * its training data's: asked for current prices, it searched for "2025"
 * and labelled the list "Prices are current estimates (2025)" (2026-10-29).
 */
export function dateLine(today: Date): string {
  const date = today.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return `\nToday's date is ${date}. Use it for anything that depends on the date: what to search for when asked for current or recent information, and the dates and years you write.`;
}

/**
 * Build a complete system prompt based on configuration
 */
export function buildSystemPrompt(config: SystemPromptConfig): BuiltPrompt {
  const includedModules: string[] = [];
  const parts: string[] = [];

  // If user has a custom prompt, use it as the base (but still add capability prompts)
  if (config.customPrompt && config.customPrompt.trim()) {
    parts.push(config.customPrompt);
    includedModules.push("custom");
  } else {
    // Use minimal prompt for phi (small context) or full base prompt
    if (config.modelFamily === "phi") {
      parts.push(MINIMAL_PROMPT);
      includedModules.push("minimal-base");
    } else {
      parts.push(BASE_PROMPT);
      includedModules.push("base");

      // Add model-family specific prompt
      const familyPrompt = MODEL_FAMILY_PROMPTS[config.modelFamily];
      if (familyPrompt) {
        parts.push(familyPrompt);
        includedModules.push(`family-${config.modelFamily}`);
      }
    }
  }

  // Add capability-based prompts. Not for a model with native calls: the
  // models that have them (Qwen3.8, Bonsai 2 27B, Gemma 4) do all three
  // unasked, and every request carries the prompt, ~500 characters of an
  // 8k window that the tools already fill to a third (2026-11-05)
  const generalAdvice = !config.nativeTools;
  if (generalAdvice && config.capabilities.includes("complexReasoning")) {
    parts.push(REASONING_PROMPT);
    includedModules.push("reasoning");
  }

  if (generalAdvice && config.capabilities.includes("codeGeneration")) {
    parts.push(CODE_GENERATION_PROMPT);
    includedModules.push("code-generation");
  }

  if (generalAdvice && config.capabilities.includes("structuredOutput")) {
    parts.push(STRUCTURED_OUTPUT_PROMPT);
    includedModules.push("structured-output");
  }

  // Every model but the minimal-prompt ones: a chart is a format the app
  // offers, not something a model does unasked
  if (config.modelFamily !== "phi" || config.customPrompt?.trim()) {
    parts.push(CHART_PROMPT);
    includedModules.push("charts");
  }

  // Add MCP tool prompt if enabled.
  // Only describe tools the connected servers actually expose - never a
  // hardcoded guess, or the model is told about tools that do not exist.
  const tools =
    config.nativeTools && config.planOnly
      ? (config.availableTools ?? []).filter((tool) => !isMutatingTool(tool))
      : (config.availableTools ?? []);

  // Web search is a tool now, offered when Settings > Web Search is on
  if (config.mcpEnabled && tools.some((tool) => tool.name === "web_search")) {
    parts.push(WEB_SEARCH_PROMPT);
    includedModules.push("web-search");
  }
  if (
    config.mcpEnabled &&
    (tools.length > 0 || (config.nativeTools && config.planOnly))
  ) {
    if (config.nativeTools) {
      parts.push(
        generateNativeToolPrompt(
          tools,
          config.allowedPaths,
          config.planOnly,
          config.seeItThrough
        )
      );
      includedModules.push(config.planOnly ? "plan-mode" : "tool-calling");
      includedModules.push("native-tools");
    } else if (config.planOnly) {
      // Plan mode replaces the tool instructions rather than adding to them
      parts.push(generatePlanModePrompt(tools, config.allowedPaths));
      includedModules.push("plan-mode");
    } else {
      parts.push(TOOL_CALLING_PROMPT);
      parts.push(generateMCPToolPrompt(tools, config.allowedPaths));
      includedModules.push("tool-calling");
      includedModules.push("mcp-tools");
    }
  }

  // Last, so the change at midnight leaves the rest of the prompt cached
  parts.push(dateLine(config.today ?? new Date()));
  includedModules.push("date");

  const prompt = parts.join("\n");

  // Rough token estimate (1 token ≈ 4 chars for English)
  const estimatedTokens = Math.ceil(prompt.length / 4);

  return {
    prompt,
    includedModules,
    estimatedTokens,
  };
}

/**
 * The prompt family for a model: a library model's chatTemplate
 * (profiles/models.json), else a guess from the name
 */
export function detectModelFamily(modelName: string): ModelFamily {
  const name = modelName.toLowerCase();

  // A hosted model is reached through a chat API that shapes its prompt: the
  // local families' templates and tool markers do not apply, whatever the
  // model is called
  if (name.startsWith("remote:")) return "generic";

  const known = MODEL_CATALOG.find((model) => model.name === modelName);
  if (known) return promptFamilyOf(known) ?? "generic";

  if (name.includes("llama")) return "llama";
  if (name.includes("qwen")) return "qwen";
  if (name.includes("mistral") || name.includes("mixtral")) return "mistral";
  if (name.includes("phi")) return "phi";
  if (name.includes("gemma")) return "gemma";
  if (name.includes("deepseek")) return "deepseek";

  return "generic";
}

/**
 * Whether the model's tools go to it as definitions and its calls come back
 * structured. Local: the Gemma 4 family and the catalog's nativeToolCalls
 * models. Hosted: every model, unless its provider listed what the model
 * takes and tools were not among them (`hostedTools` false,
 * RemoteEndpoint.tools). A hosted API returns structured calls; asked for
 * SHIELD's text form instead, deepseek-v4.1-flash mixed in its own DSML
 * markup and 5 of its calls failed in two short sessions (Experiential,
 * 2026-11-15).
 */
export function usesNativeToolCalling(
  modelName: string,
  hostedTools?: boolean
): boolean {
  if (modelName.toLowerCase().startsWith("remote:"))
    return hostedTools !== false;
  return (
    /(?:^|[^a-z0-9])gemma[-_ ]?4(?=$|[^a-z0-9])/i.test(modelName) ||
    MODEL_CATALOG.some(
      (model) => model.nativeToolCalls && model.name === modelName
    )
  );
}

/**
 * Get capabilities from model config
 */
export function getCapabilitiesFromModel(modelCapabilities: {
  toolCalling?: boolean;
  complexReasoning?: boolean;
  webSearch?: boolean;
  structuredOutput?: boolean;
  codeGeneration?: boolean;
  longContext?: boolean;
}): PromptCapability[] {
  const caps: PromptCapability[] = [];

  if (modelCapabilities.toolCalling) caps.push("toolCalling");
  if (modelCapabilities.complexReasoning) caps.push("complexReasoning");
  if (modelCapabilities.webSearch) caps.push("webSearch");
  if (modelCapabilities.structuredOutput) caps.push("structuredOutput");
  if (modelCapabilities.codeGeneration) caps.push("codeGeneration");
  if (modelCapabilities.longContext) caps.push("longContext");

  return caps;
}

/**
 * Get a simple default prompt (for settings default)
 */
export function getDefaultSystemPrompt(): string {
  return BASE_PROMPT;
}

/**
 * True for BASE_PROMPT, MINIMAL_PROMPT and older saved copies of them (every
 * version opened this way), which buildSystemPrompt adds itself. Not "You are
 * SHIELD" alone: the team's orchestrator prompt opens with that too, and was
 * dropped as a default from 2026-10-22 to 10-24.
 */
export function isBuiltInPrompt(prompt: string): boolean {
  return prompt.startsWith("You are SHIELD, a helpful");
}
