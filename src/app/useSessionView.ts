/**
 * The open session: the view's kind of conversation, a Code session's
 * folder and its AGENTS.md, memory notes, history, and the model loader
 */

import { useEffect } from "react";
import { useConversationSync } from "../hooks/useConversationSync";
import { useModelLoader } from "../hooks/useModelLoader";
import { sameFolder, useApplyWorkspace } from "../hooks/useApplyWorkspace";
import { kindOf, ofKind, viewKind } from "../lib/sessions";
import { useInstructionsStore } from "../stores/instructions-store";
import { useMemoryNotesStore } from "../stores/memory-notes-store";
import type { AppCore } from "./useAppCore";

export function useSessionView(core: AppCore) {
  const {
    currentConversation,
    createNewConversation,
    currentModelId,
    activeView,
    conversations,
    loadConversation,
    isCodeSession,
    settings,
    isModelLoaded,
    setChatHistory,
    clearHistory,
    setMessages,
    toolPolicy,
    currentModel,
    isInitialized,
    isLoading,
    loadModel,
    setCurrentModelId,
    installedModels,
  } = core;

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

  return {
    activeKind,
    applyWorkspace,
    sessionFolder,
    folderReady,
    instructions,
    handleModelSelect,
  };
}

export type SessionView = ReturnType<typeof useSessionView>;
