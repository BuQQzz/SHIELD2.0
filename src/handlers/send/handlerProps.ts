/** What createMessageHandler is given */

import type { Message } from "../../hooks/useLlama";
import type { AppSettings, ModelSettings } from "../../types/settings";
import type { ConversationKind } from "../../types/conversation";
import type { ToolCallRequest } from "../mcpToolHandler";
import type { MCPToolResult } from "@/types";

export interface MessageHandlerProps {
  isModelLoaded: boolean;
  currentConversation: {
    id: string;
    messages: Message[];
    /** Code sessions have the file tools; chats (and older chats) do not */
    kind?: ConversationKind;
    /** Led by an orchestrator that delegates; it has no file tools itself */
    team?: boolean;
  } | null;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  setIsGenerating: (value: boolean) => void;
  setStreamingContent: (value: string) => void;
  streamingContentRef: React.MutableRefObject<string>;
  sendStreamingMessage: (
    message: string,
    onToken: (token: string) => void,
    options?: {
      temperature?: number;
      maxTokens?: number;
      topP?: number;
      topK?: number;
      repeatPenalty?: number;
      thinking?: boolean;
    }
  ) => Promise<string>;
  addMessage: (message: Message) => void;
  generateTitle: (userMessage: string) => Promise<string | null>;
  updateTitle: (title: string) => void;
  saveCurrentConversation: () => Promise<void>;
  modelSettings: ModelSettings;
  handleToolCallRequest?: (request: ToolCallRequest) => Promise<MCPToolResult>;
  isMCPReady?: boolean;
  /**
   * The model that is loaded now. The conversation's own modelId is the one
   * it was created with and is not updated when the user switches: a Code
   * session made on Bonsai and run on a hosted model still said Bonsai, so
   * its team ran one agent at a time (2026-11-16)
   */
  currentModelId?: string;
}

/** The settings as they are when a message is sent */
export type SendSettings = AppSettings;
