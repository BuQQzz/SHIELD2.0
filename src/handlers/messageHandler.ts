import type { Message } from "../hooks/useLlama";
import { useSettingsStore } from "../store/settingsStore";
import { useGenerationStore } from "../store/generationStore";
import { useConversationStore } from "@/stores/conversation-store";
import { APP_RUN } from "@/lib/interruptedTurn";
import { kindOf } from "../lib/sessions";
import { generateMessageId } from "./send/messageId";
import type { MessageHandlerProps } from "./send/handlerProps";
import { modelMessage } from "./send/modelMessage";
import { firstReply } from "./send/firstReply";
import { runToolRounds } from "./send/toolRounds";
import { readProjectFile } from "./projectFile";
import { keepFiles } from "./userEdits";
import { noteUnappliedEdits } from "./send/unappliedEdits";

export { generateMessageId } from "./send/messageId";
export { refersToFiles } from "./send/modelMessage";

export function createMessageHandler(props: MessageHandlerProps) {
  const {
    isModelLoaded,
    currentConversation,
    setMessages,
    setIsGenerating,
    setStreamingContent,
    streamingContentRef,
    sendStreamingMessage,
    addMessage,
    generateTitle,
    updateTitle,
    saveCurrentConversation,
    modelSettings,
    handleToolCallRequest,
    isMCPReady = false,
    currentModelId,
  } = props;
  // Web search is a tool the model calls (web_search, fetch_page) rather
  // than a search run before the message
  // `modelNote` goes to the model with the message but is not shown or
  // saved as what the user typed (the facts behind "Draft AGENTS.md")
  // `shown`: the message is in the chat already (steer left over at the end
  // of a turn, sent as the next message)
  return async (
    content: string,
    options?: { modelNote?: string; shown?: boolean }
  ) => {
    if (!isModelLoaded) {
      return;
    }

    // Add user message FIRST so UI updates immediately
    const userMessage: Message = {
      id: generateMessageId(),
      role: "user",
      content,
      timestamp: new Date(),
    };

    if (!options?.shown) {
      setMessages((prev) => [...prev, userMessage]);
      addMessage(userMessage);
    }
    const turn = useGenerationStore.getState().beginTurn();
    // Saved with the chat as the turn goes: found after a restart, the
    // chat offers to carry on (lib/interruptedTurn.ts)
    const turnChat = useConversationStore.getState().currentConversation?.id;
    if (turnChat) {
      useConversationStore.getState().updateConversation({
        turnRunning: APP_RUN,
        turnModel: currentModelId,
      });
      void saveCurrentConversation().catch(() => undefined);
    }

    setIsGenerating(true);
    setStreamingContent("");
    streamingContentRef.current = "";

    const assistantMessageId = generateMessageId();

    try {
      const { settings } = useSettingsStore.getState();

      // File tools, and everything that pushes the model towards them,
      // belong to Code sessions
      const fileTools = kindOf(currentConversation) === "code";
      // The orchestrator of an agent team has no file tools: nudging it to
      // use them would only make it ask for what it cannot have
      const teamMode = !!currentConversation?.team;
      const messageWithContext = await modelMessage(
        content,
        options?.modelNote,
        { currentConversation, settings, fileTools, teamMode, isMCPReady }
      );

      const returnedResponse = await sendStreamingMessage(
        messageWithContext,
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
          // The orchestrator only routes: no long thought for a greeting
          ...(teamMode ? { thinking: false } : {}),
        }
      );

      const assistantMessage = await firstReply(returnedResponse, {
        content,
        assistantMessageId,
        settings,
        fileTools,
        teamMode,
        isMCPReady,
        props,
      });

      setMessages((prev) => [...prev, assistantMessage]);
      addMessage(assistantMessage);
      setStreamingContent("");
      streamingContentRef.current = "";

      // Check for MCP tool calls in the AI response
      if (handleToolCallRequest) {
        await runToolRounds(assistantMessage, handleToolCallRequest, {
          content,
          settings,
          teamMode,
          turn,
          props,
        });
      }

      if (fileTools) await noteUnappliedEdits();

      // Generate title for first message in conversation
      if (currentConversation && currentConversation.messages.length === 0) {
        const generatedTitle = await generateTitle(content);
        if (generatedTitle) {
          updateTitle(generatedTitle);
        }
      }

      await saveCurrentConversation();
    } catch (err) {
      console.error("[MessageHandler] Error during message handling:", err);
      console.error(
        "[MessageHandler] Error stack:",
        err instanceof Error ? err.stack : "N/A"
      );

      const isAbortError =
        err instanceof Error &&
        (err.name === "AbortError" || err.message.includes("abort"));

      if (isAbortError) {
        console.log("[MessageHandler] Aborted by user");
        if (streamingContentRef.current) {
          const assistantMessage: Message = {
            id: assistantMessageId,
            role: "assistant",
            content: streamingContentRef.current,
            timestamp: new Date(),
          };
          setMessages((prev) => [...prev, assistantMessage]);
          addMessage(assistantMessage);
          await saveCurrentConversation();
        }
        setStreamingContent("");
        streamingContentRef.current = "";
      } else {
        console.error("Error generating response:", err);
        // The message and the rounds done before the error were never
        // saved: the chat was gone from the list (2026-11-05, a Code
        // session ending on the empty-reply notice)
        await saveCurrentConversation();
      }
    } finally {
      setIsGenerating(false);
      const open = useConversationStore.getState().currentConversation;
      // As the turn leaves them, stopped or not: what differs by the next
      // message was changed by someone else
      if (open && open.id === turnChat && kindOf(open) === "code") {
        await keepFiles(open.id, open.messages, readProjectFile);
      }
      if (open && open.id === turnChat && open.turnRunning) {
        useConversationStore
          .getState()
          .updateConversation({ turnRunning: undefined });
        void saveCurrentConversation().catch(() => undefined);
      }
    }
  };
}
