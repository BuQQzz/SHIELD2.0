/** The model's first reply to a message, asked once more to act when it only talked */

import type { Message } from "../../hooks/useLlama";
import { useGenerationStore } from "../../store/generationStore";
import { extractToolCalls } from "../mcpToolHandler";
import {
  hasUnsupportedNativeToolCall,
  UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE,
} from "../toolCallParsing";
import {
  announcesWithoutActing,
  buildActNowPrompt,
  buildMCPRetryPrompt,
  shouldRetryWithMCP,
} from "../mcpRetryPolicy";
import { isCarryOn } from "../resumeNote";
import { parseAllThinking } from "../../utils/thinkingParser";
import { detectTruncation } from "../../utils/messageTruncation";
import { refersToFiles } from "./modelMessage";
import type { MessageHandlerProps, SendSettings } from "./handlerProps";

/**
 * The reply as a chat message. A reply that refused the files or only said
 * what it would do is asked again, once, to act.
 */
export async function firstReply(
  returnedResponse: string,
  {
    content,
    assistantMessageId,
    settings,
    fileTools,
    teamMode,
    isMCPReady,
    props: {
      streamingContentRef,
      setStreamingContent,
      sendStreamingMessage,
      modelSettings,
    },
  }: {
    content: string;
    assistantMessageId: string;
    settings: SendSettings;
    fileTools: boolean;
    teamMode: boolean;
    isMCPReady: boolean;
    props: MessageHandlerProps;
  }
): Promise<Message> {
  // The returned reply is complete; the streamed one only when nothing
  // came back. Streamed tokens can arrive after the reply (a cached
  // reply at 70 tok/s) and be missed: the chat kept "I'll check the
  // current Node.js release version for you by" - 57 of 212 characters,
  // without its tool call (2026-09-24).
  const finalContent = returnedResponse || streamingContentRef.current;
  const unsupportedNativeCall = hasUnsupportedNativeToolCall(finalContent);
  const safeFinalContent = unsupportedNativeCall
    ? UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE
    : finalContent;

  // Parse and extract thinking/reasoning content from various XML formats
  const { reasoning, thinking, processedContent } = parseAllThinking(
    safeFinalContent,
    false,
    settings.webSearch.showReasoning
  );

  let assistantProcessedContent = processedContent;
  let assistantReasoning = reasoning;
  let assistantThinking = thinking;
  // A retry is still the same visible reply. Preserve a capsule written
  // by the first attempt if the retry has enough room and writes none.
  let replySummary = useGenerationStore.getState().lastSummary;
  let replyCapsule = useGenerationStore.getState().lastCapsule;

  const hasToolCalls =
    extractToolCalls(processedContent, {
      enableOpenAIToolCalls: true,
      enableXmlToolCalls: true,
    }).length > 0;

  const canRetry =
    !unsupportedNativeCall &&
    !hasToolCalls &&
    fileTools &&
    !teamMode &&
    isMCPReady &&
    (settings.mcp.allowedTools?.length ?? 0) > 0;
  const refused = canRetry && shouldRetryWithMCP(content, processedContent);
  // Said what it would do to the files and stopped: asked to do it
  const onlyAnnounced =
    canRetry &&
    !refused &&
    // "continue" names no file, and is answered with "I'll now write…"
    (refersToFiles(content) || isCarryOn(content)) &&
    announcesWithoutActing(processedContent);
  const shouldRunMCPRetry = refused || onlyAnnounced;

  if (shouldRunMCPRetry) {
    setStreamingContent("");
    streamingContentRef.current = "";

    const retryResponse = await sendStreamingMessage(
      refused
        ? buildMCPRetryPrompt(content, settings.mcp.allowedTools)
        : buildActNowPrompt(),
      (token) => {
        streamingContentRef.current += token;
        setStreamingContent(streamingContentRef.current);
      },
      {
        temperature: 0.2,
        maxTokens: modelSettings.maxTokens,
        topP: 0.9,
        topK: 40,
        repeatPenalty: 1.1,
      }
    );

    const retryFinalContent = retryResponse || streamingContentRef.current;
    const safeRetryContent = hasUnsupportedNativeToolCall(retryFinalContent)
      ? UNSUPPORTED_NATIVE_TOOL_CALL_MESSAGE
      : retryFinalContent;
    const retryParsed = parseAllThinking(
      safeRetryContent,
      false,
      settings.webSearch.showReasoning
    );

    assistantProcessedContent = retryParsed.processedContent;
    assistantReasoning = retryParsed.reasoning;
    assistantThinking = retryParsed.thinking;
    replySummary = useGenerationStore.getState().lastSummary ?? replySummary;
    replyCapsule = useGenerationStore.getState().lastCapsule ?? replyCapsule;
  }

  // Detect truncation
  const wasTruncated =
    !unsupportedNativeCall &&
    detectTruncation(finalContent, {
      maxTokens: modelSettings.maxTokens,
    });

  const assistantMessage: Message = {
    id: assistantMessageId,
    role: "assistant",
    content: assistantProcessedContent,
    timestamp: new Date(),
    truncated: wasTruncated,
    reasoning: assistantReasoning,
    thinking: assistantThinking,
    stats: useGenerationStore.getState().lastStats ?? undefined,
    summary: replySummary ?? undefined,
    capsule: replyCapsule ?? undefined,
  };
  return assistantMessage;
}
