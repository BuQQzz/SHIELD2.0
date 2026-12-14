"use client";

import { useCallback } from "react";
import { ThemeProvider } from "./components/theme/ThemeProvider";
import { Toaster } from "./components/ui/sonner";
import { useConversationStore } from "./stores/conversation-store";
import { useProjectStore } from "./stores/project-store";
import { useSettingsStore } from "./store/settingsStore";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { sameFolder } from "./hooks/useApplyWorkspace";
import { kindOf } from "./lib/sessions";
import { DRAFT_REQUEST, draftNote } from "./config/agentsMd";
import { createAppShortcuts } from "./config/shortcuts";
import { usePhoneBridge } from "./phone/usePhoneBridge";
import { isRemoteModelId } from "./services/remote/remoteEndpoint";
import { useAppCore } from "./app/useAppCore";
import { useAppSetup } from "./app/useAppSetup";
import { useSessionView } from "./app/useSessionView";
import { useModelSwitch } from "./app/useModelSwitch";
import { useChatTurns } from "./app/useChatTurns";
import { usePhoneModels } from "./app/usePhoneModels";
import { useTurnActions } from "./app/useTurnActions";
import { AppView } from "./app/AppView";
import "./App.css";

/**
 * The app, built from the hooks in src/app/ in this order (the order their
 * effects run in): useAppCore (state), useAppSetup (startup, tool requests,
 * the system prompt), useSessionView (the open session and its folder),
 * useModelSwitch, useChatTurns (sending and running a turn), the phone
 * bridge, useTurnActions (continue, resume, queue). AppView draws it.
 */
function App() {
  const core = useAppCore();
  const {
    messages,
    setMessages,
    streamingContent,
    isGenerating,
    currentModelId,
    inputRef,
    settingsOpen,
    setSettingsOpen,
    setActiveView,
    isModelLoaded,
    isLoading,
    currentModel,
    error,
    memoryPrompt,
    clearHistory,
    modelOptions,
    currentConversation,
    createNewConversation,
    loadConversation,
    updateConversation,
    saveCurrentConversation,
    settings,
    chatMode,
    isCodeSession,
  } = core;
  const setup = useAppSetup(core);
  const { pendingRequest, runningTool, handleApprove, handleDeny } = setup;
  const session = useSessionView(core);
  const {
    activeKind,
    applyWorkspace,
    sessionFolder,
    folderReady,
    instructions,
    handleModelSelect,
  } = session;
  const switcher = useModelSwitch(core, setup, session);
  const turns = useChatTurns(core, setup);
  const { handleSendMessage, handleStopGenerating, handleNewChat } = turns;
  const phoneModels = usePhoneModels(core);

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
    openChat: loadConversation,
    newChat: () => handleNewChat(),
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
  const actions = useTurnActions(core, turns, session);

  // A new Code session starts in a folder the user picks - or in its
  // project's folder, without asking; a project without one takes the
  // folder picked for its first session
  const handleNewSession = useCallback(
    async (projectId?: string) => {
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
      setMessages([]);
      await clearHistory();
    },
    [
      currentConversation,
      saveCurrentConversation,
      createNewConversation,
      currentModelId,
      clearHistory,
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

  const showAgentsMdHint =
    isCodeSession &&
    isModelLoaded &&
    folderReady &&
    !!sessionFolder &&
    !isGenerating &&
    instructions.loaded &&
    sameFolder(instructions.folder ?? undefined, sessionFolder) &&
    instructions.files.length === 0;

  return (
    <AppView
      core={core}
      setup={setup}
      switcher={switcher}
      turns={turns}
      actions={actions}
      folderReady={folderReady}
      sessionFolder={sessionFolder}
      showAgentsMdHint={showAgentsMdHint}
      handleNew={handleNew}
      approveTool={approveTool}
      denyTool={denyTool}
      handleChooseSessionFolder={handleChooseSessionFolder}
      handleDraftAgentsMd={handleDraftAgentsMd}
      onOpenLibrary={() => setActiveView("library")}
    />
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
