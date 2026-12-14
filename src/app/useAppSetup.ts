/**
 * Work at startup (settings, the Hugging Face token, MCP), the tool requests
 * that wait for the user, and the system prompt the model is given
 */

import { useEffect } from "react";
import { useMCPDialogs } from "../hooks/useMCPDialogs";
import { useMCPSystemPrompt } from "../hooks/useMCPSystemPrompt";
import { orchestratorPrompt } from "../agents/roles";
import { parallelAgentsFor } from "../agents/parallel";
import { useInstructionsStore } from "../stores/instructions-store";
import { useMemoryNotesStore } from "../stores/memory-notes-store";
import { levelFor, useThinkingStore } from "../stores/thinking-store";
import type { AppCore } from "./useAppCore";

export function useAppSetup(core: AppCore) {
  const {
    callTool,
    toolPolicy,
    currentConversation,
    loadSettings,
    settings,
    isMCPReady,
    isMCPInitializing,
    initializeMCP,
    currentModelId,
    modelOptions,
    isModelLoaded,
    isCodeSession,
    teamMode,
    setSystemPrompt,
    currentModel,
    mcpAllowedPaths,
    mcpToolsSettled,
    memoryShared,
  } = core;

  // MCP dialog management
  const {
    pendingRequest,
    runningTool,
    handleToolCallRequest,
    handleApprove,
    handleDeny,
  } = useMCPDialogs({
    callTool,
    policy: toolPolicy,
    chatId: currentConversation?.id,
  });

  // Load settings on mount
  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  // Sync HuggingFace token to main process when settings load
  useEffect(() => {
    const syncHfToken = async () => {
      const token = settings.system.huggingFaceToken;
      try {
        await window.electronAPI.modelDownload.setHfToken(token || undefined);
      } catch (error) {
        console.error("Failed to sync HF token:", error);
      }
    };
    syncHfToken();
  }, [settings.system.huggingFaceToken]);

  // Auto-initialize MCP at startup
  useEffect(() => {
    const autoInitializeMCP = async () => {
      if (isMCPReady || isMCPInitializing) {
        return;
      }

      try {
        await initializeMCP();
      } catch (error) {
        console.error("Failed to auto-initialize MCP:", error);
      }
    };

    autoInitializeMCP();
  }, [isMCPReady, isMCPInitializing, initializeMCP]);

  // The thinking level picked for this model goes to every request
  const thinkingLevel = useThinkingStore((state) =>
    levelFor(state.levels, currentModelId)
  );
  useEffect(() => {
    void window.llama?.setThinkingLevel?.(thinkingLevel);
  }, [thinkingLevel, currentModelId]);

  // MCP system prompt management - builds model-specific prompts
  const currentModelConfig = modelOptions.find((m) => m.id === currentModelId);
  // The open code session's AGENTS.md, read into its prompt
  const projectInstructions = useInstructionsStore((state) => state.text);
  const projectListing = useInstructionsStore((state) => state.listing);
  // What SHIELD remembers about the user and this folder
  const memoryNotes = useMemoryNotesStore((state) => state.section);
  // Real tool list from the connected MCP servers
  useMCPSystemPrompt({
    isModelLoaded,
    isMCPReady,
    // A chat without web search has no tools at all
    mcpEnabled: isCodeSession || toolPolicy.advertisedTools.length > 0,
    baseSystemPrompt: teamMode
      ? orchestratorPrompt(parallelAgentsFor(currentModelId))
      : settings.system.systemPrompt,
    setSystemPrompt,
    modelName: currentModelConfig?.name,
    hostedTools: currentModel?.nativeToolCalls,
    modelCapabilities: currentModelConfig?.capabilities,
    availableTools: toolPolicy.advertisedTools,
    allowedPaths: isCodeSession && !teamMode ? mcpAllowedPaths : [],
    planOnly: toolPolicy.isPlanning,
    toolsLoading: !mcpToolsSettled,
    projectInstructions: isCodeSession ? projectInstructions : "",
    projectListing: isCodeSession ? projectListing : undefined,
    memoryNotes: teamMode || !memoryShared ? "" : memoryNotes,
  });

  return {
    pendingRequest,
    runningTool,
    handleToolCallRequest,
    handleApprove,
    handleDeny,
    currentModelConfig,
  };
}

export type AppSetup = ReturnType<typeof useAppSetup>;
