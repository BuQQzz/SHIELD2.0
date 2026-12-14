/** Picking another model in a chat with history: warned, with a handoff offered */

import { useCallback, useState } from "react";
import type { ModelOption } from "../config/models";
import {
  HANDOFF_SYSTEM_PROMPT,
  handoffMessage,
  writeHandoff,
} from "../handlers/handoff";
import type { AppCore } from "./useAppCore";
import type { AppSetup } from "./useAppSetup";
import type { SessionView } from "./useSessionView";

export function useModelSwitch(
  core: AppCore,
  { currentModelConfig }: AppSetup,
  { handleModelSelect }: SessionView
) {
  const {
    currentConversation,
    currentModelId,
    createNewConversation,
    setMessages,
    clearHistory,
    inputRef,
  } = core;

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

  return {
    pendingModel,
    setPendingModel,
    switchingModel,
    switchError,
    setSwitchError,
    selectModel,
    switchAnyway,
    switchWithHandoff,
  };
}

export type ModelSwitch = ReturnType<typeof useModelSwitch>;
