/**
 * MCP System Prompt Hook
 *
 * Manages system prompt composition based on model capabilities,
 * MCP readiness, and user settings. Uses the new prompt builder system.
 */

import { useEffect, useMemo } from "react";
import {
  buildSystemPrompt,
  detectModelFamily,
  getCapabilitiesFromModel,
  isBuiltInPrompt,
  usesNativeToolCalling,
} from "@/config/systemPrompts";
import { isMutatingTool } from "@/config/toolClassification";
import { instructionsSection, listingSection } from "@/config/agentsMd";
import type { SystemPromptConfig, ToolDefinition } from "@/types/prompts";
import { runProfileFor } from "@/handlers/runRules";

interface UseMCPSystemPromptProps {
  isModelLoaded: boolean;
  isMCPReady: boolean;
  mcpEnabled: boolean;
  baseSystemPrompt: string;
  setSystemPrompt: (prompt: string, tools?: ToolDefinition[]) => Promise<void>;
  /** Optional: Model name for model-specific prompts */
  modelName?: string;
  /** Whether the loaded hosted model takes tool definitions; unset: its provider did not say (ModelInfo.nativeToolCalls) */
  hostedTools?: boolean;
  /** Optional: Model capabilities for capability-based prompts */
  modelCapabilities?: {
    toolCalling?: boolean;
    complexReasoning?: boolean;
    webSearch?: boolean;
    structuredOutput?: boolean;
    codeGeneration?: boolean;
    longContext?: boolean;
  };
  /** Tools exposed by the connected MCP servers */
  availableTools?: ToolDefinition[];
  /** True while the MCP tool list is still being fetched */
  toolsLoading?: boolean;
  /** Directories the MCP servers are permitted to touch */
  allowedPaths?: string[];
  /** Plan mode - read tools investigate; changes are described only */
  planOnly?: boolean;
  /** The code session's project instructions (AGENTS.md), if any */
  projectInstructions?: string;
  /** The code session folder's file tree as it opened */
  projectListing?: string[];
  /** SHIELD's memory notes for this conversation, read as it opened */
  memoryNotes?: string;
}

export function useMCPSystemPrompt({
  isModelLoaded,
  isMCPReady,
  mcpEnabled,
  baseSystemPrompt,
  setSystemPrompt,
  modelName,
  hostedTools,
  modelCapabilities,
  availableTools,
  toolsLoading = false,
  allowedPaths,
  planOnly = false,
  projectInstructions = "",
  projectListing,
  memoryNotes = "",
}: UseMCPSystemPromptProps) {
  // Detect model family from name
  const modelFamily = useMemo(
    () => detectModelFamily(modelName || "generic"),
    [modelName]
  );

  // Get capabilities array from model config
  const capabilities = useMemo(
    () => getCapabilitiesFromModel(modelCapabilities || {}),
    [modelCapabilities]
  );
  const nativeTools = usesNativeToolCalling(modelName ?? "", hostedTools);
  const seeItThrough = runProfileFor(modelName) === "cloud";

  useEffect(() => {
    console.log("[MCP] System prompt effect triggered", {
      isModelLoaded,
      isMCPReady,
      mcpEnabled,
      modelFamily,
      capabilities,
      shouldAddMCP: isMCPReady && mcpEnabled,
    });

    // Only set system prompt if model is loaded
    if (!isModelLoaded) {
      console.log(
        "[MCP] ⏳ Model not loaded yet, skipping system prompt update"
      );
      return;
    }

    // Check if user has a custom prompt (different from default)
    const isCustomPrompt =
      baseSystemPrompt && !isBuiltInPrompt(baseSystemPrompt);

    // MCP is up but we have not heard back from the servers yet. Publishing
    // now would hand the model a prompt with no tools, and it would correctly
    // answer "I can't do that" until the real list arrives.
    if (isMCPReady && mcpEnabled && toolsLoading) {
      console.log(
        "[MCP] ⏳ Waiting for the MCP tool list before setting prompt"
      );
      return;
    }

    if (isMCPReady && mcpEnabled) {
      const offeredTools =
        nativeTools && planOnly
          ? (availableTools ?? []).filter((tool) => !isMutatingTool(tool))
          : (availableTools ?? []);
      // Build prompt with MCP tools enabled
      const config: SystemPromptConfig = {
        modelFamily,
        capabilities,
        customPrompt: isCustomPrompt ? baseSystemPrompt : undefined,
        mcpEnabled: true,
        nativeTools,
        availableTools: offeredTools,
        allowedPaths,
        planOnly,
        seeItThrough,
      };

      const {
        prompt: builtPrompt,
        includedModules,
        estimatedTokens,
      } = buildSystemPrompt(config);

      console.log("[MCP] ✅ Built system prompt with MCP");
      console.log("[MCP] - Model family:", modelFamily);
      console.log("[MCP] - Included modules:", includedModules);
      console.log("[MCP] - Estimated tokens:", estimatedTokens);
      console.log("[MCP] - Tool count:", offeredTools.length);
      console.log("[MCP] - Full prompt length:", builtPrompt.length);

      const folder = allowedPaths?.length === 1 ? allowedPaths[0] : undefined;
      setSystemPrompt(
        builtPrompt +
          (folder ? listingSection(folder, projectListing ?? []) : "") +
          instructionsSection(projectInstructions) +
          memoryNotes,
        nativeTools ? offeredTools : []
      );
    } else {
      // Build prompt without MCP tools
      const config: SystemPromptConfig = {
        modelFamily,
        capabilities,
        customPrompt: isCustomPrompt ? baseSystemPrompt : undefined,
        mcpEnabled: false,
      };

      const {
        prompt: builtPrompt,
        includedModules,
        estimatedTokens,
      } = buildSystemPrompt(config);

      console.log("[MCP] ❌ MCP not ready or not enabled");
      console.log("[MCP] - Model family:", modelFamily);
      console.log("[MCP] - Included modules:", includedModules);
      console.log("[MCP] - Estimated tokens:", estimatedTokens);

      setSystemPrompt(
        builtPrompt + instructionsSection(projectInstructions) + memoryNotes,
        []
      );
    }
  }, [
    isModelLoaded,
    isMCPReady,
    mcpEnabled,
    baseSystemPrompt,
    setSystemPrompt,
    modelFamily,
    nativeTools,
    capabilities,
    availableTools,
    toolsLoading,
    allowedPaths,
    planOnly,
    seeItThrough,
    projectInstructions,
    projectListing,
    memoryNotes,
  ]);
}
