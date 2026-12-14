/**
 * Sending a message and running its turn: the sampling it is sent with, the
 * agent team, steering a running turn, and what waits for the turn to end
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useAppHandlers } from "../hooks/useAppHandlers";
import { useAgentTeam } from "../hooks/useAgentTeam";
import type { Message } from "../hooks/useLlama";
import { useRecommendedSampling } from "../hooks/useRecommendedSampling";
import { effectiveSampling } from "../services/modelSampling";
import { useTeamStore } from "../stores/team-store";
import { useGenerationStore } from "../store/generationStore";
import { useMemoryNotesStore } from "../stores/memory-notes-store";
import { sendWhatWaits } from "../handlers/steer";
import { generateMessageId } from "../handlers/messageHandler";
import { restoreRuns } from "../agents/runView";
import { teamFor } from "../agents/team";
import { runProfileFor } from "../handlers/runRules";
import type { AppCore } from "./useAppCore";
import type { AppSetup } from "./useAppSetup";

export function useChatTurns(
  core: AppCore,
  { handleToolCallRequest, currentModelConfig }: AppSetup
) {
  const {
    isModelLoaded,
    currentModelId,
    settings,
    isMCPReady,
    toolPolicy,
    currentConversation,
    workerPolicy,
    mcpAllowedPaths,
    currentModel,
    messages,
    streamingContentRef,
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
    isGenerating,
    teamMode,
    inputRef,
  } = core;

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

  return {
    teamActivity,
    handleSendMessage,
    handleStopGenerating,
    handleClearHistory,
    handleNewChat,
    handleContinue,
    handleEditMessage,
    handleRegenerateMessage,
    isGeneratingRef,
    afterTurn,
  };
}

export type ChatTurns = ReturnType<typeof useChatTurns>;
