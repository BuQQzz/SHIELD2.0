import { ipcRenderer } from "electron";
import type { ToolDefinition } from "../../src/types/prompts";
import type { Message } from "../../src/types/conversation";
import type {
  ChatProgress,
  ChatResult,
  ContextBreakdown,
  ContextPlan,
  ContextUsage,
  MemoryCheck,
} from "../../src/types/electron";
import type { RecommendedSampling } from "../../src/services/modelSampling";

export interface ModelConfig {
  /** Library model id (src/config/models.ts) */
  id: string;
  name: string;
  uri: string;
  contextSize?: number;
  speculative?: "off";
  allowLowMemory?: boolean;
  nativeToolCalls?: boolean;
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  thinking?: boolean;
}

export interface LlamaAPI {
  initialize: () => Promise<{ success: boolean; error?: string }>;
  loadModel: (config: ModelConfig) => Promise<{
    success: boolean;
    error?: string;
    warning?: string;
    memory?: MemoryCheck;
  }>;
  chat: (message: string, options?: ChatOptions) => Promise<ChatResult>;
  chatStreaming: (
    message: string,
    options?: ChatOptions
  ) => Promise<ChatResult>;
  getContextUsage: () => Promise<{
    success: boolean;
    context?: ContextUsage | null;
  }>;
  getContextBreakdown: () => Promise<{
    success: boolean;
    breakdown?: ContextBreakdown | null;
    error?: string;
  }>;
  getRecommendedSampling: (modelId: string) => Promise<{
    success: boolean;
    sampling?: RecommendedSampling | null;
    error?: string;
  }>;
  getContextPlan: (modelId: string) => Promise<{
    success: boolean;
    plan?: ContextPlan;
    error?: string;
  }>;
  onToken: (callback: (token: string) => void) => () => void;
  onProgress: (callback: (progress: ChatProgress) => void) => () => void;
  getModelInfo: () => Promise<{
    success: boolean;
    info?: ModelConfig | null;
    error?: string;
  }>;
  isModelLoaded: () => Promise<{
    success: boolean;
    loaded?: boolean;
    error?: string;
  }>;
  clearHistory: () => Promise<{ success: boolean; error?: string }>;
  setChatHistory: (
    messages: Message[]
  ) => Promise<{ success: boolean; error?: string }>;
  /** Sub-agent sessions (agent teams): a chat of their own on the loaded model */
  /** Text a sub-agent's model is writing, as it streams (the Team panel) */
  onAgentToken: (
    callback: (event: { sessionId: string; token: string }) => void
  ) => () => void;
  agentOpen: (
    systemPrompt: string,
    tools?: ToolDefinition[]
  ) => Promise<{ success: boolean; sessionId?: string; error?: string }>;
  agentChat: (
    sessionId: string,
    message: string,
    options?: {
      temperature?: number;
      maxTokens?: number;
      topP?: number;
      topK?: number;
      repeatPenalty?: number;
      thinking?: boolean;
    }
  ) => Promise<{ success: boolean; response?: string; error?: string }>;
  agentContext: (sessionId: string) => Promise<{
    success: boolean;
    used?: number;
    size?: number;
    error?: string;
  }>;
  agentClose: (
    sessionId: string
  ) => Promise<{ success: boolean; error?: string }>;
  stopGeneration: () => Promise<{ success: boolean; error?: string }>;
  requestStatus: () => Promise<{
    success: boolean;
    status?: {
      agent: boolean;
      phase: "summarising" | "reading" | "writing";
      elapsedMs: number;
      idleMs: number;
    } | null;
  }>;
  rescue: (action: "nudge" | "skip" | "restart") => Promise<{
    success: boolean;
    cutOff?: boolean;
    error?: string;
  }>;
  setSystemPrompt: (
    prompt: string,
    tools?: ToolDefinition[]
  ) => Promise<{ success: boolean; error?: string }>;
  /** How long the model thinks: a level from src/config/thinking.ts */
  setThinkingLevel: (
    level: string
  ) => Promise<{ success: boolean; error?: string }>;
  getSystemPrompt: () => Promise<{
    success: boolean;
    prompt?: string;
    error?: string;
  }>;
  generateTitle: (
    userMessage: string
  ) => Promise<{ success: boolean; title?: string; error?: string }>;
}

// Expose protected methods to renderer process
export const llamaAPI: LlamaAPI = {
  initialize: () => ipcRenderer.invoke("llama:initialize"),
  loadModel: (config) => ipcRenderer.invoke("llama:loadModel", config),
  chat: (message, options) =>
    ipcRenderer.invoke("llama:chat", message, options),
  chatStreaming: (message, options) =>
    ipcRenderer.invoke("llama:chatStreaming", message, options),
  onToken: (callback) => {
    const subscription = (_event: Electron.IpcRendererEvent, token: string) =>
      callback(token);
    ipcRenderer.on("llama:token", subscription);
    return () => ipcRenderer.removeListener("llama:token", subscription);
  },
  onProgress: (callback) => {
    const subscription = (
      _event: Electron.IpcRendererEvent,
      progress: ChatProgress
    ) => callback(progress);
    ipcRenderer.on("llama:progress", subscription);
    return () => ipcRenderer.removeListener("llama:progress", subscription);
  },
  getContextUsage: () => ipcRenderer.invoke("llama:getContextUsage"),
  getContextBreakdown: () => ipcRenderer.invoke("llama:getContextBreakdown"),
  getRecommendedSampling: (modelId) =>
    ipcRenderer.invoke("llama:getRecommendedSampling", modelId),
  getContextPlan: (modelId) =>
    ipcRenderer.invoke("llama:getContextPlan", modelId),
  getModelInfo: () => ipcRenderer.invoke("llama:getModelInfo"),
  isModelLoaded: () => ipcRenderer.invoke("llama:isModelLoaded"),
  clearHistory: () => ipcRenderer.invoke("llama:clearHistory"),
  setChatHistory: (messages) =>
    ipcRenderer.invoke("llama:setChatHistory", messages),
  onAgentToken: (callback) => {
    const subscription = (
      _event: Electron.IpcRendererEvent,
      payload: { sessionId: string; token: string }
    ) => callback(payload);
    ipcRenderer.on("llama:agentToken", subscription);
    return () => ipcRenderer.removeListener("llama:agentToken", subscription);
  },
  agentOpen: (systemPrompt, tools) =>
    ipcRenderer.invoke("llama:agentOpen", systemPrompt, tools),
  agentChat: (sessionId, message, options) =>
    ipcRenderer.invoke("llama:agentChat", sessionId, message, options),
  agentContext: (sessionId) =>
    ipcRenderer.invoke("llama:agentContext", sessionId),
  agentClose: (sessionId) => ipcRenderer.invoke("llama:agentClose", sessionId),
  stopGeneration: () => ipcRenderer.invoke("llama:stopGeneration"),
  requestStatus: () => ipcRenderer.invoke("llama:requestStatus"),
  rescue: (action) => ipcRenderer.invoke("llama:rescue", action),
  setSystemPrompt: (prompt, tools) =>
    ipcRenderer.invoke("llama:setSystemPrompt", prompt, tools),
  setThinkingLevel: (level) =>
    ipcRenderer.invoke("llama:setThinkingLevel", level),
  getSystemPrompt: () => ipcRenderer.invoke("llama:getSystemPrompt"),
  generateTitle: (userMessage) =>
    ipcRenderer.invoke("llama:generateTitle", userMessage),
};
