import { useState, useEffect, useCallback, useRef } from "react";
import { isRemoteModelId } from "../services/remote/remoteEndpoint";
import type { ToolDefinition } from "../types/prompts";
import { useGenerationStore } from "../store/generationStore";
import * as bridge from "./llama/bridgeCalls";
import {
  chatOnce,
  chatStreamed,
  errorUnlessAborted,
  type StreamOptions,
} from "./llama/chatCalls";
import type { Message, MemoryPrompt, ModelInfo } from "./llama/llamaTypes";

export type { Message, MemoryPrompt, ModelInfo } from "./llama/llamaTypes";
export { throttleProgress } from "./llama/throttleProgress";

export function useLlama() {
  const [isInitialized, setIsInitialized] = useState(false);
  const [isModelLoaded, setIsModelLoaded] = useState(false);
  const [currentModel, setCurrentModel] = useState<ModelInfo | null>(null);
  // Whether the loaded model runs at a provider, for callbacks that must not
  // log what the user says to it
  const hostedRef = useRef(false);
  useEffect(() => {
    hostedRef.current = isRemoteModelId(currentModel?.id);
    useGenerationStore.getState().setHosted(hostedRef.current);
  }, [currentModel]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [memoryPrompt, setMemoryPrompt] = useState<MemoryPrompt | null>(null);

  // Initialize llama.cpp on mount
  useEffect(() => {
    const init = async () => {
      // Wait for Electron bridge to be available
      let retries = 0;
      const maxRetries = 50; // 5 seconds max
      while (!window.llama && retries < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        retries++;
      }

      if (!window.llama) {
        console.error("[useLlama] window.llama is undefined after waiting!");
        setError("Electron bridge not available");
        return;
      }

      try {
        const result = await window.llama.initialize();
        if (result.success) {
          const loaded = await bridge.findLoadedModel();
          if (loaded) {
            // A reply the previous page was streaming has no one to show it
            // to, and llama-server's single slot would make the next message
            // wait for it to finish
            await window.llama.stopGeneration();
            console.log(`[useLlama] ${loaded.name} is already loaded`);
            setCurrentModel(loaded);
            setIsModelLoaded(true);
            void useGenerationStore.getState().refreshContext();
          }
          setIsInitialized(true);
        } else {
          setError(result.error || "Failed to initialize");
          console.error("[useLlama] Initialize failed:", result.error);
        }
      } catch (err) {
        console.error("[useLlama] Initialize exception:", err);
        setError(err instanceof Error ? err.message : "Unknown error");
      }
    };
    init();
  }, []);

  const loadModel = useCallback(
    async (model: ModelInfo, options: { allowLowMemory?: boolean } = {}) => {
      setIsLoading(true);
      setError(null);
      setWarning(null);
      setMemoryPrompt(null);
      try {
        const result = await window.llama.loadModel({ ...model, ...options });
        if (result.memory) {
          // Nothing was unloaded or loaded; the user decides
          setMemoryPrompt({ model, check: result.memory });
        } else if (result.success) {
          setIsModelLoaded(true);
          // Whether a hosted model takes tool definitions is known only
          // once the main process has attached to it
          const attached = isRemoteModelId(model.id)
            ? await window.llama.getModelInfo().catch(() => null)
            : null;
          setCurrentModel({
            ...model,
            nativeToolCalls: attached?.info?.nativeToolCalls,
          });
          void useGenerationStore.getState().refreshContext();
          if (result.warning) {
            setWarning(result.warning);
          }
        } else {
          setError(result.error || "Failed to load model");
          console.error("[useLlama] Load model failed:", result.error);
        }
      } catch (err) {
        console.error("[useLlama] Load model exception:", err);
        setError(err instanceof Error ? err.message : "Unknown error");
      } finally {
        setIsLoading(false);
      }
    },
    []
  );

  const confirmLowMemory = useCallback(() => {
    if (memoryPrompt) {
      void loadModel(memoryPrompt.model, { allowLowMemory: true });
    }
  }, [memoryPrompt, loadModel]);

  const cancelLowMemory = useCallback(() => setMemoryPrompt(null), []);

  const sendMessage = useCallback(
    async (
      message: string,
      options?: { temperature?: number; maxTokens?: number }
    ) => {
      setError(null);
      try {
        return await chatOnce(message, options);
      } catch (err) {
        errorUnlessAborted(err, setError);
        throw err;
      }
    },
    []
  );

  const sendStreamingMessage = useCallback(
    async (
      message: string,
      onToken: (token: string) => void,
      options?: StreamOptions
    ) => {
      setError(null);
      try {
        return await chatStreamed(message, onToken, options, hostedRef.current);
      } catch (err) {
        console.error("[useLlama] Exception:", err);
        errorUnlessAborted(err, setError);
        throw err;
      }
    },
    []
  );

  const clearHistory = useCallback(() => bridge.clearHistory(setError), []);
  const stopGeneration = useCallback(() => bridge.stopGeneration(), []);
  const setChatHistory = useCallback(
    (messages: Message[]) => bridge.setChatHistory(messages, setError),
    []
  );
  const generateTitle = useCallback(
    (userMessage: string) => bridge.generateTitle(userMessage),
    []
  );
  const setSystemPrompt = useCallback(
    (prompt: string, tools?: ToolDefinition[]) =>
      bridge.setSystemPrompt(prompt, tools, setError),
    []
  );
  const getSystemPrompt = useCallback(() => bridge.getSystemPrompt(), []);

  return {
    isInitialized,
    isModelLoaded,
    currentModel,
    isLoading,
    error,
    warning,
    memoryPrompt,
    confirmLowMemory,
    cancelLowMemory,
    loadModel,
    sendMessage,
    sendStreamingMessage,
    clearHistory,
    setChatHistory,
    generateTitle,
    stopGeneration,
    setSystemPrompt,
    getSystemPrompt,
  };
}
