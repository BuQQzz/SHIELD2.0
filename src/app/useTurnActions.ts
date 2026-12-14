/**
 * Carrying a turn on: Continue on a paused one, resuming one SHIELD closed
 * mid-way, edit and regenerate, and a message queued behind the running turn
 */

import { useCallback, useEffect, useRef } from "react";
import { interrupted, RESUME_NOTE } from "../lib/interruptedTurn";
import { useCloudStore } from "../stores/cloud-store";
import { useGenerationStore } from "../store/generationStore";
import type { AppCore } from "./useAppCore";
import type { ChatTurns } from "./useChatTurns";
import type { SessionView } from "./useSessionView";

export function useTurnActions(
  core: AppCore,
  turns: ChatTurns,
  { handleModelSelect }: SessionView
) {
  const {
    isModelLoaded,
    modelOptions,
    currentConversation,
    currentModelId,
    updateConversation,
    saveCurrentConversation,
  } = core;
  const {
    handleSendMessage,
    handleContinue,
    afterTurn,
    handleEditMessage,
    handleRegenerateMessage,
    isGeneratingRef,
  } = turns;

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

  return {
    handleResume,
    interruptedModel,
    showInterrupted,
    handleResumeInterrupted,
    dismissInterrupted,
    handleContinueTurn,
    handleEditTurn,
    handleRegenerateTurn,
    handleQueueMessage,
  };
}

export type TurnActions = ReturnType<typeof useTurnActions>;
