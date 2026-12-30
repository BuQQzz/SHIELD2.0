/** The tool calls in a reply run, round after round, until the model stops calling */

import type { Message } from "../../hooks/useLlama";
import { withSteer } from "../steer";
import { saidNotToRun } from "../runReminder";
import { runRulesFor } from "../runRules";
import { orchestratorRounds } from "../../agents/delegate";
import { useGenerationStore } from "../../store/generationStore";
import { processMCPToolCalls } from "../mcpMessageHandler";
import { readProjectFile } from "../projectFile";
import { CLEAR_TO, COMPACT_AT } from "../../services/historyCompaction";
import { parallelAgentsFor } from "../../agents/parallel";
import { useConversationStore } from "@/stores/conversation-store";
import {
  hasUnsupportedNativeToolCall,
  UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE,
} from "../toolCallParsing";
import { getModelById } from "../../config/models";
import { askRepeat, idleCheck, spendCheck } from "../../store/turnAskStore";
import { generateMessageId } from "./messageId";
import type { MessageHandlerProps, SendSettings } from "./handlerProps";

/** Least time between saves of the chat while a turn's tool rounds run */
const MID_TURN_SAVE_MS = 15_000;

/** Runs the reply's tool calls and every round after, each reply added to the chat */
export async function runToolRounds(
  assistantMessage: Message,
  handleToolCallRequest: NonNullable<
    MessageHandlerProps["handleToolCallRequest"]
  >,
  {
    content,
    settings,
    teamMode,
    turn,
    props: {
      setMessages,
      setIsGenerating,
      setStreamingContent,
      streamingContentRef,
      sendStreamingMessage,
      addMessage,
      saveCurrentConversation,
      modelSettings,
      currentModelId,
    },
  }: {
    /** The user's message */
    content: string;
    settings: SendSettings;
    teamMode: boolean;
    turn: number;
    props: MessageHandlerProps;
  }
): Promise<void> {
  // The first round saves at once: the message and first reply are kept
  let lastSavedAt = 0;
  // Cloud models run without the local turn guards (runRules.ts)
  const rules = runRulesFor(
    currentModelId ??
      useConversationStore.getState().currentConversation?.modelId
  );
  await processMCPToolCalls(assistantMessage, {
    onToolCallDetected: handleToolCallRequest,
    addMessage,
    enableHybridParser: true,
    maxToolCallsPerTurn: settings.mcp.maxToolCallsPerTurn,
    // A hosted model's agents can work at the same time
    parallelDelegations: teamMode ? parallelAgentsFor(currentModelId) : 1,
    // Alone, no fixed cap: a research turn ran past 20 rounds while
    // still finding new pages, and stopped (2026-10-27). It is
    // checked for progress every 10 instead.
    maxToolRounds: teamMode
      ? orchestratorRounds(settings.mcp.maxToolRounds, rules.profile)
      : Infinity,
    progressCheckEvery: teamMode ? undefined : rules.progressCheckEvery,
    nudgeEachRound: rules.nudgeEachRound,
    confirmRepeat: rules.askOnRepeat ? askRepeat : undefined,
    checkIdle: rules.profile === "cloud" ? idleCheck() : undefined,
    actNowEachStall: rules.profile === "cloud",
    checkSpend:
      rules.profile === "cloud"
        ? spendCheck(
            settings.mcp.spendLimit,
            () => useGenerationStore.getState().turnCost
          )
        : undefined,
    workspaceFolder: settings.mcp.workspaceFolder,
    isStopped: () => useGenerationStore.getState().turnOver(turn),
    readFile: readProjectFile,
    retryEmptyReply: true,
    remindToRun:
      !saidNotToRun(content) &&
      Boolean(
        getModelById(
          currentModelId ??
            useConversationStore.getState().currentConversation?.modelId ??
            ""
        )?.remindToRun
      ),
    // One result at most the gap between CLEAR_TO and COMPACT_AT (~3
    // chars per token): after making room, the next result does not
    // set it off again. At a third of the window, each web page after
    // a summary forced another one (Bonsai 2 27B at 24k, 2026-10-29)
    maxResultChars: Math.max(
      2000,
      Math.floor(
        (useGenerationStore.getState().context?.size ?? 8192) *
          (COMPACT_AT - CLEAR_TO) *
          3
      )
    ),
    continueConversation: async (resultPrompt: string) => {
      // Saved as the turn goes, not only at its end: a 25-minute turn
      // was lost whole when the app closed before it finished
      // (2026-11-09). Not after every round: the file is the whole chat
      if (Date.now() - lastSavedAt > MID_TURN_SAVE_MS) {
        lastSavedAt = Date.now();
        void saveCurrentConversation().catch(() => undefined);
      }
      const toolPrompt = withSteer(
        resultPrompt,
        useGenerationStore.getState().takeSteer()
      );
      // Continue the conversation with tool results
      setIsGenerating(true);
      setStreamingContent("");
      streamingContentRef.current = "";

      const toolMessageId = generateMessageId();

      // Not setIsGenerating(false) after: the turn runs on (the next
      // tool, a delegation) until handleSend's own finally. Set false
      // here, the Stop button went and the input opened mid-turn
      const returned = await sendStreamingMessage(
        toolPrompt,
        (token) => {
          streamingContentRef.current += token;
          setStreamingContent(streamingContentRef.current);
        },
        {
          temperature: modelSettings.temperature,
          maxTokens: modelSettings.maxTokens,
          topP: modelSettings.topP,
          topK: modelSettings.topK,
          repeatPenalty: modelSettings.repeatPenalty,
          ...(teamMode ? { thinking: false } : {}),
        }
      );

      const rawToolReply = returned || streamingContentRef.current;
      const toolReply = hasUnsupportedNativeToolCall(rawToolReply)
        ? UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE
        : rawToolReply;

      const toolResponseMessage: Message = {
        id: toolMessageId,
        role: "assistant",
        content: toolReply,
        timestamp: new Date(),
        stats: useGenerationStore.getState().lastStats ?? undefined,
        summary: useGenerationStore.getState().lastSummary ?? undefined,
        capsule: useGenerationStore.getState().lastCapsule ?? undefined,
      };

      setMessages((prev) => [...prev, toolResponseMessage]);
      addMessage(toolResponseMessage);
      setStreamingContent("");
      streamingContentRef.current = "";

      // Hand the reply back so follow-up tool calls get executed too
      return toolReply;
    },
  });
}
