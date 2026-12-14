/**
 * The app's state: the model and its loading, the open conversation,
 * settings, the MCP servers, and the tool policy that follows from them
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { ChatInputRef } from "../components/chat/ChatInput";
import { useLlama, type Message } from "../hooks/useLlama";
import { useConversationStore } from "../stores/conversation-store";
import { useSettingsStore } from "../store/settingsStore";
import { useMCP } from "../hooks/useMCP";
import { useMCPTools } from "../hooks/useMCPTools";
import { useToolPolicy } from "../hooks/useToolPolicy";
import { useInstalledModels } from "../hooks/useInstalledModels";
import { useCloudStore } from "../stores/cloud-store";
import { cloudModelOptions, sharesMemory } from "../lib/cloudModels";
import { kindOf } from "../lib/sessions";
import { useMemoryNotesStore } from "../stores/memory-notes-store";
import { useChatStore } from "../stores/chat-store";
import { DEFAULT_MODEL_ID } from "../config/models";
import { shouldTurnTeamOff, teamAvailability } from "../agents/teamFit";
import type { PermissionMode } from "../types/settings";
import { runProfileFor } from "../handlers/runRules";

export function useAppCore() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const [currentModelId, setCurrentModelId] =
    useState<string>(DEFAULT_MODEL_ID);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** A section to scroll to when Settings opens */
  const [settingsFocus, setSettingsFocus] = useState<"phone" | undefined>();
  const streamingContentRef = useRef("");
  const inputRef = useRef<ChatInputRef>(null);

  // Load installed models
  const {
    installedModels,
    isLoading: isLoadingModels,
    refresh: refreshInstalledModels,
  } = useInstalledModels();
  const activeView = useChatStore((state) => state.activeView);
  const setActiveView = useChatStore((state) => state.setActiveView);

  const {
    isInitialized,
    isModelLoaded,
    currentModel,
    isLoading,
    error,
    warning,
    memoryPrompt,
    confirmLowMemory,
    cancelLowMemory,
    loadModel,
    sendStreamingMessage,
    clearHistory,
    setChatHistory,
    generateTitle,
    stopGeneration,
    setSystemPrompt,
  } = useLlama();

  // Hosted models next to the installed ones. The providers are a local file,
  // read at once; their models are fetched only when the user opens the
  // picker or Settings - never at startup.
  const cloudProviders = useCloudStore((state) => state.providers);
  const cloudFetched = useCloudStore((state) => state.fetched);
  const loadCloudProviders = useCloudStore((state) => state.loadProviders);
  useEffect(() => {
    void loadCloudProviders();
  }, [loadCloudProviders]);
  const modelOptions = useMemo(
    () => [
      ...installedModels,
      ...cloudModelOptions(cloudProviders, cloudFetched, currentModel),
    ],
    [installedModels, cloudProviders, cloudFetched, currentModel]
  );

  const {
    currentConversation,
    conversations,
    createNewConversation,
    loadConversation,
    updateConversation,
    addMessage,
    updateTitle,
    saveCurrentConversation,
  } = useConversationStore();

  // Chat is plain conversation; Code is a session on a project folder with
  // the file tools. What the model is offered follows the open conversation,
  // so a look at the library mid-session changes nothing.
  const isCodeSession = kindOf(currentConversation) === "code";

  const { settings, loadSettings } = useSettingsStore();
  const {
    isReady: isMCPReady,
    isInitializing: isMCPInitializing,
    initialize: initializeMCP,
    callTool,
  } = useMCP();

  // What the connected MCP servers actually expose
  const {
    tools: mcpServerTools,
    allowedPaths: mcpAllowedPaths,
    settled: mcpToolsSettled,
  } = useMCPTools(isMCPReady, settings.mcp?.workspaceFolder);

  // The single place the permission mode turns into behaviour: what the model
  // is told exists, what stops for a prompt, and whether anything runs.
  // A Code session can be led by an orchestrator that delegates (Team): it
  // is offered delegate and the plan only, and its sub-agents work under the
  // session's normal policy.
  const teamFit = teamAvailability(
    modelOptions.find((m) => m.id === currentModelId)
  );
  // Team on, but the model in use should not run it: it goes off, with a
  // note, and the toggle explains how to turn it on anyway
  const teamMustGoOff = shouldTurnTeamOff(
    currentConversation,
    currentModelId,
    teamFit
  );
  const teamMode =
    isCodeSession && !!currentConversation?.team && !teamMustGoOff;
  useEffect(() => {
    if (!teamMustGoOff) return;
    updateConversation({ team: false });
    toast(
      "Team turned off: this model is not suited to leading a team. You can turn it on anyway from the Team button."
    );
  }, [teamMustGoOff, updateConversation]);
  // Each conversation has its own mode; older ones use the default
  const chatMode: PermissionMode =
    currentConversation?.permissionMode ?? settings.mcp?.mode ?? "ask";
  // A reply keeps the mode it started with: picking another mid-turn
  // applies from the next message
  const [turnMode, setTurnMode] = useState<PermissionMode | null>(null);
  if (isGenerating && turnMode === null) setTurnMode(chatMode);
  else if (!isGenerating && turnMode !== null) setTurnMode(null);
  // The user's memory goes to this model (sharesMemory): local models, and
  // hosted ones held to zero retention or that the user shared it with
  const memoryShared = sharesMemory(
    modelOptions.find((m) => m.id === currentModelId)
  );
  useEffect(() => {
    useMemoryNotesStore.getState().setShared(memoryShared);
  }, [memoryShared]);
  const policyInput = {
    memoryTools: memoryShared,
    mode: turnMode ?? chatMode,
    allowedTools: settings.mcp?.allowedTools ?? [],
    serverTools: mcpServerTools,
    webSearchEnabled: settings.webSearch?.enabled ?? false,
    fileTools: isCodeSession,
    folder: isCodeSession ? currentConversation?.folder : undefined,
    backgroundJobs: runProfileFor(currentModelId) === "cloud",
  };
  const workerPolicy = useToolPolicy(policyInput);
  const toolPolicy = useToolPolicy({ ...policyInput, teamMode });

  return {
    messages,
    setMessages,
    isGenerating,
    setIsGenerating,
    streamingContent,
    setStreamingContent,
    currentModelId,
    setCurrentModelId,
    settingsOpen,
    setSettingsOpen,
    settingsFocus,
    setSettingsFocus,
    streamingContentRef,
    inputRef,
    installedModels,
    isLoadingModels,
    refreshInstalledModels,
    activeView,
    setActiveView,
    isInitialized,
    isModelLoaded,
    currentModel,
    isLoading,
    error,
    warning,
    memoryPrompt,
    confirmLowMemory,
    cancelLowMemory,
    loadModel,
    sendStreamingMessage,
    clearHistory,
    setChatHistory,
    generateTitle,
    stopGeneration,
    setSystemPrompt,
    modelOptions,
    currentConversation,
    conversations,
    createNewConversation,
    loadConversation,
    updateConversation,
    addMessage,
    updateTitle,
    saveCurrentConversation,
    isCodeSession,
    settings,
    loadSettings,
    isMCPReady,
    isMCPInitializing,
    initializeMCP,
    callTool,
    mcpAllowedPaths,
    mcpToolsSettled,
    teamFit,
    teamMode,
    chatMode,
    memoryShared,
    workerPolicy,
    toolPolicy,
  };
}

export type AppCore = ReturnType<typeof useAppCore>;
