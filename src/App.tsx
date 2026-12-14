"use client";

import {
  useState,
  useRef,
  useEffect,
  useMemo,
  useCallback,
  Suspense,
} from "react";
import { ChatLayout } from "./components/chat/ChatLayout";
import { Sidebar } from "./components/chat/Sidebar";
import { ChatHeader } from "./components/chat/ChatHeader";
import { ChatPlaceholder } from "./components/chat/ChatPlaceholder";
import { MessageList } from "./components/chat/MessageList";
import { ChatInput, type ChatInputRef } from "./components/chat/ChatInput";
import { LazySettingsDialog } from "./components/lazy";
import { ToolPermissionBar } from "./components/chat/ToolPermissionBar";
import { TurnAskBar } from "./components/chat/TurnAskBar";
import { InterruptedBar } from "./components/chat/InterruptedBar";
import { interrupted, RESUME_NOTE } from "./lib/interruptedTurn";
import {
  MemoryCheckCard,
  RememberedNotice,
} from "./components/chat/MemoryCheckCard";
import { MemoryWithheldNotice } from "./components/chat/MemoryWithheldNotice";
import { StuckBar } from "./components/chat/StuckBar";
import { ThemeProvider } from "./components/theme/ThemeProvider";
import { toast } from "sonner";
import { Toaster } from "./components/ui/sonner";
import { useLlama, type Message } from "./hooks/useLlama";
import { useConversationStore } from "./stores/conversation-store";
import { useProjectStore } from "./stores/project-store";
import { useConversationSync } from "./hooks/useConversationSync";
import { useSettingsStore } from "./store/settingsStore";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useAppHandlers } from "./hooks/useAppHandlers";
import { useModelLoader } from "./hooks/useModelLoader";
import { useMCP } from "./hooks/useMCP";
import { useMCPDialogs } from "./hooks/useMCPDialogs";
import { useMCPSystemPrompt } from "./hooks/useMCPSystemPrompt";
import { useMCPTools } from "./hooks/useMCPTools";
import { useToolPolicy } from "./hooks/useToolPolicy";
import { useAgentTeam } from "./hooks/useAgentTeam";
import { TeamPanel } from "./components/team/TeamPanel";
import { useTeamStore } from "./stores/team-store";
import { useGenerationStore } from "./store/generationStore";
import { sendWhatWaits } from "./handlers/steer";
import { generateMessageId } from "./handlers/messageHandler";
import { restoreRuns } from "./agents/runView";
import { orchestratorPrompt } from "./agents/roles";
import { parallelAgentsFor } from "./agents/parallel";
import { teamFor } from "./agents/team";
import { useInstalledModels } from "./hooks/useInstalledModels";
import { useCloudStore } from "./stores/cloud-store";
import { cloudModelOptions, sharesMemory } from "./lib/cloudModels";
import { useRecommendedSampling } from "./hooks/useRecommendedSampling";
import { effectiveSampling } from "./services/modelSampling";
import { sameFolder, useApplyWorkspace } from "./hooks/useApplyWorkspace";
import { kindOf, ofKind, viewKind } from "./lib/sessions";
import { CodeModelHint } from "./components/chat/CodeModelHint";
import { AgentsMdHint } from "./components/chat/AgentsMdHint";
import { PlanPanel } from "./components/chat/PlanPanel";
import { SwitchModelDialog } from "./components/chat/SwitchModelDialog";
import {
  HANDOFF_SYSTEM_PROMPT,
  handoffMessage,
  writeHandoff,
} from "./handlers/handoff";
import { editPlan } from "./handlers/sessionPlan";
import { useInstructionsStore } from "./stores/instructions-store";
import { useMemoryNotesStore } from "./stores/memory-notes-store";
import { levelFor, useThinkingStore } from "./stores/thinking-store";
import { DRAFT_REQUEST, draftNote } from "./config/agentsMd";
import { useChatStore } from "./stores/chat-store";
import { ModelLibraryPage } from "./components/library/ModelLibraryPage";
import { PluginsPage } from "./components/plugins/PluginsPage";
import { LowMemoryDialog } from "./components/models/LowMemoryDialog";
import {
  DEFAULT_MODEL_ID,
  isRuntimeAvailable,
  type ModelOption,
} from "./config/models";
import { createAppShortcuts } from "./config/shortcuts";
import { parseModelSize, usePhoneBridge } from "./phone/usePhoneBridge";
import { isRemoteModelId } from "./services/remote/remoteEndpoint";
import { shouldTurnTeamOff, teamAvailability } from "./agents/teamFit";
import type { PermissionMode } from "./types/settings";
import { runProfileFor } from "./handlers/runRules";
import "./App.css";

function App() {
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

  // Initialize a new conversation if none exists
  useEffect(() => {
    if (!currentConversation) {
      createNewConversation("New Chat", currentModelId);
    }
  }, [currentConversation, createNewConversation, currentModelId]);

  // Each view shows its own kind of session: opening Chat or Code goes to
  // that kind's latest conversation, or starts one
  const activeKind = viewKind(activeView);
  useEffect(() => {
    if (!activeKind || !currentConversation) return;
    if (kindOf(currentConversation) === activeKind) return;
    const latest = ofKind(conversations, activeKind)[0];
    if (latest) {
      void loadConversation(latest.id);
    } else {
      createNewConversation(
        activeKind === "code" ? "New session" : "New Chat",
        currentModelId,
        { kind: activeKind }
      );
    }
  }, [
    activeKind,
    currentConversation,
    conversations,
    loadConversation,
    createNewConversation,
    currentModelId,
  ]);

  // A Code session's file tools work in its project folder
  const applyWorkspace = useApplyWorkspace();
  const sessionFolder = isCodeSession ? currentConversation?.folder : undefined;
  useEffect(() => {
    if (!sessionFolder) return;
    if (sameFolder(sessionFolder, settings.mcp?.workspaceFolder)) return;
    void applyWorkspace(sessionFolder);
  }, [sessionFolder, settings.mcp?.workspaceFolder, applyWorkspace]);
  // Nothing is sent from a Code session until its folder is in effect: the
  // file server restarts on a switch, and a message in that second would
  // have run tools in the previous session's folder
  const folderReady =
    !isCodeSession ||
    (!!sessionFolder &&
      sameFolder(sessionFolder, settings.mcp?.workspaceFolder));

  // Its AGENTS.md: read when the folder is in effect, and again after each
  // message, so one the model just wrote is picked up
  const messageCount = currentConversation?.messages.length ?? 0;
  const instructions = useInstructionsStore();
  useEffect(() => {
    void useInstructionsStore
      .getState()
      .load(folderReady ? sessionFolder : undefined, currentConversation?.id);
  }, [sessionFolder, folderReady, messageCount, currentConversation?.id]);

  // Its memory notes: once per conversation, from its folder or the user's
  useEffect(() => {
    if (isCodeSession && !folderReady) return;
    void useMemoryNotesStore
      .getState()
      .load(
        currentConversation?.id,
        isCodeSession ? (sessionFolder ?? null) : null
      );
  }, [isCodeSession, sessionFolder, folderReady, currentConversation?.id]);

  // Sync messages and restore chat history
  useConversationSync({
    currentConversation,
    isModelLoaded,
    setChatHistory,
    clearHistory,
    setMessages,
    planOnly: toolPolicy.isPlanning,
    // A reload at a new context size is a new session, so history is restored
    modelKey: currentModel
      ? `${currentModel.uri}|${currentModel.contextSize ?? "auto"}`
      : undefined,
  });

  // Model loading hook
  const { handleModelSelect } = useModelLoader({
    isInitialized,
    isModelLoaded,
    isLoading,
    currentModel,
    currentModelId,
    loadModel,
    setCurrentModelId,
    installedModels,
  });

  // Switching models inside a chat that already has messages changes who
  // wrote its history: the new model reads turns it did not write (which
  // drifts its output), and re-reads the whole chat. Warn, and offer a fresh
  // session opened with a short handoff instead.
  const [pendingModel, setPendingModel] = useState<ModelOption | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const usedChat = (currentConversation?.messages.length ?? 0) > 0;

  const selectModel = useCallback(
    (model: ModelOption) => {
      if (usedChat && model.id !== currentModelId) {
        setSwitchError(null);
        setPendingModel(model);
        return;
      }
      void handleModelSelect(model);
    },
    [usedChat, currentModelId, handleModelSelect]
  );

  // The parting model writes the handoff, in a session of its own that never
  // touches this chat's history
  const askHandoff = useCallback(async (transcript: string) => {
    const opened = await window.llama.agentOpen(HANDOFF_SYSTEM_PROMPT);
    if (!opened.success || !opened.sessionId) {
      throw new Error(opened.error ?? "Could not start the handoff.");
    }
    try {
      const result = await window.llama.agentChat(
        opened.sessionId,
        transcript,
        { temperature: 0.3, maxTokens: 700, thinking: false }
      );
      if (!result.success || !result.response) {
        throw new Error(result.error ?? "The handoff came back empty.");
      }
      return result.response;
    } finally {
      await window.llama.agentClose(opened.sessionId);
    }
  }, []);

  const switchAnyway = useCallback(() => {
    const model = pendingModel;
    setPendingModel(null);
    if (model) void handleModelSelect(model);
  }, [pendingModel, handleModelSelect]);

  const switchWithHandoff = useCallback(async () => {
    const model = pendingModel;
    if (!model || !currentConversation) return;
    setSwitchingModel(true);
    setSwitchError(null);
    try {
      const briefing = await writeHandoff(
        currentConversation.messages,
        askHandoff
      );
      const from = currentModelConfig?.displayName;
      // The new session carries the same kind, folder and project
      createNewConversation("New session", model.id, {
        kind: currentConversation.kind ?? "chat",
        folder: currentConversation.folder,
        projectId: currentConversation.projectId,
      });
      setMessages([]);
      await clearHistory();
      await handleModelSelect(model);
      // Ready to send, not sent: the user reads the briefing and continues
      inputRef.current?.restore(
        handoffMessage({
          ...briefing,
          fromModel: from,
          toModel: model.displayName,
        })
      );
      setPendingModel(null);
    } catch (error) {
      setSwitchError(
        error instanceof Error ? error.message : "Could not write the handoff."
      );
    } finally {
      setSwitchingModel(false);
    }
  }, [
    pendingModel,
    currentConversation,
    currentModelConfig,
    askHandoff,
    createNewConversation,
    clearHistory,
    handleModelSelect,
  ]);

  // The loaded model's own sampling, unless the user turned that off:
  // SHIELD's one global setting did not suit every model (2026-09-26)
  const recommendedSampling = useRecommendedSampling(
    isModelLoaded ? currentModelId : null
  );
  // Tool calls copy paths exactly: a recommended temperature is capped then
  const toolsAvailable =
    settings.mcp.enabled && isMCPReady && toolPolicy.advertisedTools.length > 0;
  const modelSettings = useMemo(
    () =>
      settings.model.useModelSampling === false
        ? settings.model
        : {
            ...settings.model,
            ...effectiveSampling(settings.model, recommendedSampling, {
              toolsAvailable,
            }),
          },
    [settings.model, recommendedSampling, toolsAvailable]
  );

  // The orchestrator's delegate calls run sub-agents; every other call goes
  // to the usual handler
  const { handleToolCall, activity: teamActivity } = useAgentTeam({
    conversationId: currentConversation?.id,
    handleToolCallRequest,
    workerPolicy,
    allowedPaths: mcpAllowedPaths,
    workspaceFolder: settings.mcp?.workspaceFolder,
    modelName: currentModelConfig?.name,
    hostedTools: currentModel?.nativeToolCalls,
    sampling: modelSettings,
  });

  // App handlers hook
  const {
    handleSendMessage: sendMessage,
    handleStopGenerating,
    handleClearHistory,
    handleNewChat,
    handleContinue,
    handleEditMessage,
    handleRegenerateMessage,
  } = useAppHandlers({
    isModelLoaded,
    currentConversation,
    messages,
    streamingContentRef,
    modelSettings,
    currentModelId,
    setMessages,
    setIsGenerating,
    setStreamingContent,
    sendStreamingMessage,
    addMessage,
    generateTitle,
    updateTitle,
    saveCurrentConversation,
    stopGeneration,
    clearHistory,
    setChatHistory,
    createNewConversation,
    handleToolCallRequest: handleToolCall, // Pass MCP handler
    isMCPReady,
  });

  // Opening a session brings back what its agents did (Team panel)
  const openConversationId = currentConversation?.id;
  const savedRuns = currentConversation?.agentRuns;
  useEffect(() => {
    if (openConversationId && savedRuns?.length) {
      useTeamStore
        .getState()
        .hydrate(openConversationId, restoreRuns(savedRuns));
    }
  }, [openConversationId, savedRuns]);

  // The latest of each, for a turn that outlives the render it began in
  const sendRef = useRef(sendMessage);
  sendRef.current = sendMessage;
  const isGeneratingRef = useRef(isGenerating);
  isGeneratingRef.current = isGenerating;
  const conversationIdRef = useRef(currentConversation?.id);
  conversationIdRef.current = currentConversation?.id;

  // A new user message lets the orchestrator delegate again
  const beginTurn = useCallback(() => {
    if (!currentConversation) return;
    teamFor(currentConversation.id).beginTurn(runProfileFor(currentModelId));
    useTeamStore.getState().beginTurn(currentConversation.id);
  }, [currentConversation, currentModelId]);

  // What was sent or queued during a turn, once it ends - whichever handler
  // ran it: Continue and Regenerate mark the chat busy too
  const afterTurn = useCallback(
    (conversationId: string | undefined) => {
      const generation = useGenerationStore.getState;
      return sendWhatWaits({
        canGoOn: () =>
          !generation().stopRequested &&
          conversationIdRef.current === conversationId,
        takeSteer: () => generation().takeSteer(),
        nextQueued: () => generation().nextQueued(),
        takeQueue: () => generation().takeQueue(),
        send: async (content, options) => {
          beginTurn();
          await sendRef.current(content, options);
        },
        restore: (text) => inputRef.current?.restore(text),
      });
    },
    [beginTurn]
  );

  const handleSendMessage = useCallback(
    async (...args: Parameters<typeof sendMessage>) => {
      const [content] = args;
      // What the user says about themselves is kept (memory notes)
      if (!teamMode) void useMemoryNotesStore.getState().fromMessage(content);
      // A turn is running: the message steers it, taken with the next tool
      // result (handlers/steer.ts)
      if (isGeneratingRef.current) {
        const message: Message = {
          id: generateMessageId(),
          role: "user",
          content,
          timestamp: new Date(),
          steer: true,
        };
        setMessages((prev) => [...prev, message]);
        addMessage(message);
        useGenerationStore.getState().addSteer(content);
        return;
      }
      beginTurn();
      await sendRef.current(...args);
      await afterTurn(currentConversation?.id);
    },
    [
      currentConversation,
      setMessages,
      addMessage,
      beginTurn,
      afterTurn,
      teamMode,
    ]
  );

  // What the phone may switch to: the installed models SHIELD can run, and
  // whatever is loaded now (a hosted model included)
  const phoneModels = useMemo(() => {
    const local = installedModels
      .filter((m) => isRuntimeAvailable(m))
      .map((m) => ({
        id: m.id,
        name: m.displayName,
        sizeBytes: parseModelSize(m.size),
      }));
    if (currentModel && !local.some((m) => m.id === currentModel.id)) {
      local.unshift({
        id: currentModel.id,
        name:
          modelOptions.find((m) => m.id === currentModel.id)?.displayName ??
          currentModel.name,
        sizeBytes: undefined,
        ...(isRemoteModelId(currentModel.id) ? { remote: true } : {}),
      });
    }
    return local;
  }, [installedModels, currentModel, modelOptions]);

  // The SHIELD phone app's turns run here, through the same send as the
  // composer (src/phone). Idle until a paired phone sends something.
  const { approveFromDesktop, denyFromDesktop } = usePhoneBridge({
    messages,
    streamingContent,
    isGenerating,
    runningTool,
    pendingRequest,
    conversation: currentConversation
      ? {
          id: currentConversation.id,
          title: currentConversation.title,
          messageCount: currentConversation.messages.length,
        }
      : null,
    isModelLoaded,
    isModelLoading: isLoading,
    model: currentModel
      ? {
          id: currentModel.id,
          // The name the desktop's picker shows, not the file's
          name:
            modelOptions.find((m) => m.id === currentModel.id)?.displayName ??
            currentModel.name,
          remote: isRemoteModelId(currentModel.id),
        }
      : null,
    models: phoneModels,
    loadError: error,
    lowMemory: memoryPrompt !== null,
    loadModel: (id) => {
      const option = modelOptions.find((m) => m.id === id);
      if (option) void handleModelSelect(option);
    },
    permissionMode: settings.mcp?.mode ?? "ask",
    chatMode: currentConversation
      ? { chatId: currentConversation.id, mode: chatMode }
      : null,
    setChatMode: (chatId, mode) =>
      useConversationStore.getState().setPermissionMode(chatId, mode),
    send: (text) => handleSendMessage(text),
    stop: handleStopGenerating,
    approve: () => void handleApprove(false),
    deny: handleDeny,
    folderReady,
    // The desktop shows what the phone opened, in its own view
    openChat: async (id) => {
      await loadConversation(id);
      const open = useConversationStore.getState().currentConversation;
      if (open?.id === id) setActiveView(kindOf(open));
    },
    // The new chat and the view change in one update (see handleNewSession)
    newChat: (projectId) => {
      handleNewChat(projectId);
      setActiveView("chat");
    },
    newSession: async (folder, projectId) => {
      const store = useProjectStore.getState();
      await store.loadProjects();
      const { projects } = useProjectStore.getState();
      let project = projectId
        ? projects.find((p) => p.id === projectId)
        : projects.find((p) => sameFolder(p.folder, folder));
      if (projectId && !project) return "That project isn't on the PC anymore.";
      const dir = folder ?? project?.folder;
      if (!dir) return "Pick a folder for the session.";
      // A folder outside every project becomes one, as New project does here
      project ??= (await store.createProject("", dir)) ?? undefined;
      await handleNewSession(project?.id, dir);
      return null;
    },
    markPhoneChat: () => updateConversation({ origin: "phone" }),
    setPermissionMode: async (mode) => {
      const { settings: current, updateSettings } = useSettingsStore.getState();
      await updateSettings({ mcp: { ...current.mcp, mode } });
    },
  });
  const approveTool = useCallback(
    (remember: boolean) => {
      approveFromDesktop();
      return handleApprove(remember);
    },
    [approveFromDesktop, handleApprove]
  );
  const denyTool = useCallback(() => {
    denyFromDesktop();
    handleDeny();
  }, [denyFromDesktop, handleDeny]);

  // The Continue button on a paused turn: the same as replying "continue"
  const handleResume = useCallback(
    () => void handleSendMessage("continue"),
    [handleSendMessage]
  );
  // A turn SHIELD closed in the middle of: carry on, with a note saying so
  // After a restart no model is loaded, and a message sent then is dropped:
  // the model the turn ran on is loaded first (live, 2026-11-23)
  const modelLoadedRef = useRef(isModelLoaded);
  modelLoadedRef.current = isModelLoaded;
  const interruptedModel = modelOptions.find(
    (m) => m.id === currentConversation?.turnModel
  );
  // Cloud models are listed once fetched, which a restart has not done yet
  const turnModel = currentConversation?.turnModel;
  const showInterrupted = interrupted(currentConversation?.turnRunning);
  useEffect(() => {
    if (showInterrupted && turnModel && !interruptedModel) {
      void useCloudStore.getState().fetchModels();
    }
  }, [showInterrupted, turnModel, interruptedModel]);
  const handleResumeInterrupted = useCallback(async () => {
    if (
      interruptedModel &&
      (!isModelLoaded || currentModelId !== interruptedModel.id)
    ) {
      await handleModelSelect(interruptedModel);
      // The send goes through the handler of the render that has it loaded
      for (let i = 0; i < 100 && !modelLoadedRef.current; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await handleSendMessage("Continue", { modelNote: RESUME_NOTE });
  }, [
    interruptedModel,
    isModelLoaded,
    currentModelId,
    handleModelSelect,
    handleSendMessage,
  ]);
  const dismissInterrupted = useCallback(() => {
    updateConversation({ turnRunning: undefined });
    void saveCurrentConversation().catch(() => undefined);
  }, [updateConversation, saveCurrentConversation]);
  const handleContinueTurn = useCallback(
    async (messageId: string) => {
      await handleContinue(messageId);
      await afterTurn(currentConversation?.id);
    },
    [handleContinue, afterTurn, currentConversation]
  );
  const handleEditTurn = useCallback(
    async (...args: Parameters<typeof handleEditMessage>) => {
      await handleEditMessage(...args);
      await afterTurn(currentConversation?.id);
    },
    [handleEditMessage, afterTurn, currentConversation]
  );
  const handleRegenerateTurn = useCallback(
    async (...args: Parameters<typeof handleRegenerateMessage>) => {
      await handleRegenerateMessage(...args);
      await afterTurn(currentConversation?.id);
    },
    [handleRegenerateMessage, afterTurn, currentConversation]
  );

  // Held for its own turn once the running one ends (handleSendMessage)
  const handleQueueMessage = useCallback(
    (content: string) => {
      if (isGeneratingRef.current) {
        useGenerationStore.getState().addQueued(content);
      } else {
        void handleSendMessage(content);
      }
    },
    [handleSendMessage]
  );

  // A new Code session starts in a folder the user picks - or in its
  // project's folder, without asking; a project without one takes the
  // folder picked for its first session. The phone passes its folder.
  const handleNewSession = useCallback(
    async (projectId?: string, given?: string) => {
      // No project picked: stay in the open code session's folder. Asking for
      // a folder every time opened a picker that was easy to miss, and the
      // button seemed to do nothing (2026-12-11)
      const here =
        !projectId &&
        currentConversation?.kind === "code" &&
        currentConversation.folder
          ? currentConversation
          : undefined;
      const project =
        (projectId ?? here?.projectId)
          ? useProjectStore
              .getState()
              .projects.find((p) => p.id === (projectId ?? here?.projectId))
          : undefined;
      const folder =
        given ??
        project?.folder ??
        here?.folder ??
        (await window.electronAPI.mcp.chooseWorkspace());
      if (!folder) return;
      if (project && !project.folder) {
        await useProjectStore.getState().updateProject(project.id, { folder });
      }
      if (currentConversation?.messages.length) await saveCurrentConversation();
      // A new session in the same folder keeps Team on, like the permission
      // mode would: turning it on again for every session was easy to miss
      // (2026-12-11, the agents never ran)
      const sameFolderTeam =
        currentConversation?.kind === "code" &&
        currentConversation.folder === folder &&
        !!currentConversation.team;
      // The new session first; the effect above then applies its folder.
      // Applied here first, while the previous session was still open, the
      // effect switched back to that session's folder and then forward
      // again: two file-server restarts, and a tool list read in between
      // with no file tools (2026-09-28).
      createNewConversation("New session", currentModelId, {
        kind: "code",
        folder,
        projectId: project?.id,
        team: sameFolderTeam,
        teamOverride: sameFolderTeam
          ? currentConversation?.teamOverride
          : undefined,
      });
      // In the same update as the new session, so the view's effect never
      // sees Code view with a chat open (or the reverse) and opens another
      setActiveView("code");
      setMessages([]);
      await clearHistory();
    },
    [
      currentConversation,
      saveCurrentConversation,
      createNewConversation,
      currentModelId,
      clearHistory,
      setActiveView,
    ]
  );

  // A Code session opened from the view itself has no folder yet
  const handleChooseSessionFolder = useCallback(async () => {
    const picked = await window.electronAPI.mcp.chooseWorkspace();
    if (!picked) return;
    const folder = await applyWorkspace(picked);
    if (folder) updateConversation({ folder });
  }, [applyWorkspace, updateConversation]);

  // "Draft one": the model writes AGENTS.md from facts SHIELD gathered;
  // the facts go to the model only, the chat shows the short request
  const handleDraftAgentsMd = useCallback(async () => {
    if (!sessionFolder) return;
    const facts = await window.conversations.projectFacts(sessionFolder);
    await handleSendMessage(DRAFT_REQUEST, { modelNote: draftNote(facts) });
  }, [sessionFolder, handleSendMessage]);

  const handleNew = useCallback(
    (kind = activeKind ?? kindOf(currentConversation), projectId?: string) => {
      if (kind === "code") void handleNewSession(projectId);
      else handleNewChat(projectId);
    },
    [activeKind, currentConversation, handleNewSession, handleNewChat]
  );

  // Keyboard shortcuts
  useKeyboardShortcuts(
    createAppShortcuts(
      isGenerating,
      settingsOpen,
      () => handleNew(),
      handleStopGenerating,
      () => inputRef.current?.focus(),
      setSettingsOpen
    )
  );

  return (
    <ChatLayout
      sidebar={
        <Sidebar
          onNewChat={handleNew}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      }
    >
      {activeView === "library" && (
        <ModelLibraryPage
          currentModelId={currentModelId}
          isModelLoaded={isModelLoaded}
          isModelLoading={isLoading}
          onLoadModel={selectModel}
          onInstalledChange={refreshInstalledModels}
        />
      )}
      {activeView === "plugins" && (
        <PluginsPage currentModel={currentModelConfig} />
      )}
      <div
        className={
          activeView === "chat" || activeView === "code"
            ? "flex h-full"
            : "hidden"
        }
      >
        <div className="flex h-full min-w-0 flex-1 flex-col">
          <ChatHeader
            modelName={
              // A hosted model's id names its provider too: show its own name
              currentModelConfig?.runtime === "remote"
                ? currentModelConfig.displayName
                : currentModel?.name
            }
            isLoading={isLoading || isLoadingModels}
            error={error}
            warning={warning}
            onClearHistory={handleClearHistory}
            onOpenPhoneSettings={() => {
              setSettingsFocus("phone");
              setSettingsOpen(true);
            }}
          />
          {messages.length === 0 && !streamingContent ? (
            <ChatPlaceholder
              modelLoaded={isModelLoaded}
              isLoading={isLoading}
              selectedModelName={
                currentModelConfig && isRuntimeAvailable(currentModelConfig)
                  ? currentModelConfig.displayName
                  : undefined
              }
              onLoadSelected={
                currentModelConfig
                  ? () => selectModel(currentModelConfig)
                  : undefined
              }
              onOpenLibrary={() => setActiveView("library")}
              onPromptClick={folderReady ? handleSendMessage : undefined}
              code={
                isCodeSession
                  ? {
                      folder: currentConversation?.folder,
                      onChooseFolder: handleChooseSessionFolder,
                    }
                  : undefined
              }
            />
          ) : (
            <MessageList
              messages={messages}
              streamingContent={streamingContent}
              isGenerating={isGenerating}
              onContinue={handleContinueTurn}
              onResume={handleResume}
              onEditMessage={handleEditTurn}
              onRegenerateMessage={handleRegenerateTurn}
              runningTool={
                runningTool ??
                (teamActivity
                  ? {
                      tool: "delegate",
                      serverName: "agents",
                      target: teamActivity,
                    }
                  : null)
              }
            />
          )}
          {isCodeSession && currentConversation?.plan && (
            <PlanPanel
              plan={currentConversation.plan}
              onChange={(steps) => void editPlan(steps)}
            />
          )}
          <ToolPermissionBar
            request={pendingRequest}
            onApprove={approveTool}
            onDeny={denyTool}
          />
          <TurnAskBar />
          <InterruptedBar
            show={!isGenerating && showInterrupted}
            model={interruptedModel?.displayName}
            onContinue={() => void handleResumeInterrupted()}
            onDismiss={dismissInterrupted}
          />
          <StuckBar isGenerating={isGenerating} />
          {!isGenerating && !pendingRequest && <MemoryCheckCard />}
          <RememberedNotice />
          <MemoryWithheldNotice model={currentModelConfig} />
          {isCodeSession &&
            isModelLoaded &&
            folderReady &&
            sessionFolder &&
            !isGenerating &&
            instructions.loaded &&
            sameFolder(instructions.folder ?? undefined, sessionFolder) &&
            instructions.files.length === 0 && (
              <AgentsMdHint
                key={sessionFolder}
                folder={sessionFolder}
                onDraft={() => void handleDraftAgentsMd()}
              />
            )}
          {isCodeSession && isModelLoaded && (
            <CodeModelHint
              currentModelId={currentModelId}
              models={modelOptions}
              onLoad={selectModel}
            />
          )}
          <ChatInput
            ref={inputRef}
            onSend={handleSendMessage}
            onQueue={handleQueueMessage}
            isGenerating={isGenerating}
            onStop={handleStopGenerating}
            disabled={!isModelLoaded || !folderReady}
            showFolder={isCodeSession}
            teamAvailability={teamFit}
            modelId={currentModelId}
            modelName={currentModelConfig?.displayName}
            models={modelOptions}
            onSelectModel={selectModel}
            isModelLoading={isLoading}
            isModelLoaded={isModelLoaded}
            onOpenLibrary={() => setActiveView("library")}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        </div>
        {isCodeSession && (
          <TeamPanel
            conversationId={currentConversation?.id}
            teamMode={teamMode}
          />
        )}
      </div>

      <Suspense fallback={null}>
        <LazySettingsDialog
          open={settingsOpen}
          onOpenChange={(open) => {
            setSettingsOpen(open);
            if (!open) setSettingsFocus(undefined);
          }}
          focus={settingsFocus}
          onApplySystemPrompt={setSystemPrompt}
          currentModel={modelOptions.find((m) => m.id === currentModelId)}
        />
      </Suspense>

      <LowMemoryDialog
        prompt={memoryPrompt}
        onContinue={confirmLowMemory}
        onCancel={cancelLowMemory}
      />

      <SwitchModelDialog
        open={pendingModel !== null}
        fromModel={currentModelConfig?.displayName}
        toModel={pendingModel?.displayName}
        busy={switchingModel}
        error={switchError}
        onHandoff={() => void switchWithHandoff()}
        onSwitchAnyway={switchAnyway}
        onCancel={() => {
          setPendingModel(null);
          setSwitchError(null);
        }}
      />
    </ChatLayout>
  );
}

function AppWithTheme() {
  return (
    <ThemeProvider defaultTheme="system" storageKey="shield-ui-theme">
      <App />
      <Toaster />
    </ThemeProvider>
  );
}

export default AppWithTheme;
