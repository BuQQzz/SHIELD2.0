/**
 * Calls to the main process's chat session that need no state of the
 * hook's: each logs and reports its own failure
 */

import type { ToolDefinition } from "../../types/prompts";
import { useGenerationStore } from "../../store/generationStore";
import type { Message, ModelInfo } from "./llamaTypes";

type SetError = (error: string | null) => void;

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : "Unknown error";

/**
 * The model the main process already holds, or null. A window reload
 * (Ctrl+R, or the one that follows a renderer crash) starts this page from
 * scratch while the model stays loaded.
 */
export async function findLoadedModel(): Promise<ModelInfo | null> {
  try {
    const [loaded, info] = await Promise.all([
      window.llama.isModelLoaded(),
      window.llama.getModelInfo(),
    ]);
    if (!loaded.loaded || !info.info) return null;
    const { id, name, uri, contextSize, nativeToolCalls } = info.info;
    return { id, name, uri, contextSize, nativeToolCalls };
  } catch (err) {
    console.warn("[useLlama] Could not ask which model is loaded:", err);
    return null;
  }
}

export async function clearHistory(setError: SetError): Promise<void> {
  if (!window.llama) {
    console.warn(
      "[useLlama] clearHistory called but window.llama not available"
    );
    return;
  }
  setError(null);
  try {
    await window.llama.clearHistory();
    void useGenerationStore.getState().refreshContext();
  } catch (err) {
    console.error("[useLlama] clearHistory failed:", err);
    setError(errorText(err));
  }
}

export async function stopGeneration(): Promise<void> {
  if (!window.llama) {
    console.warn(
      "[useLlama] stopGeneration called but window.llama not available"
    );
    return;
  }
  try {
    await window.llama.stopGeneration();
  } catch (err) {
    console.error("[useLlama] stopGeneration failed:", err);
  }
}

export async function setChatHistory(
  messages: Message[],
  setError: SetError
): Promise<void> {
  if (!window.llama) {
    console.warn(
      "[useLlama] setChatHistory called but window.llama not available"
    );
    return;
  }
  try {
    await window.llama.setChatHistory(messages);
    void useGenerationStore.getState().refreshContext();
  } catch (err) {
    console.error("[useLlama] setChatHistory failed:", err);
    setError(errorText(err));
  }
}

export async function generateTitle(
  userMessage: string
): Promise<string | null> {
  if (!window.llama) {
    console.warn(
      "[useLlama] generateTitle called but window.llama not available"
    );
    return null;
  }
  try {
    const result = await window.llama.generateTitle(userMessage);
    if (result.success && result.title) {
      return result.title;
    }
    return null;
  } catch (err) {
    console.error("[useLlama] generateTitle failed:", err);
    return null;
  }
}

export async function setSystemPrompt(
  prompt: string,
  tools: ToolDefinition[] | undefined,
  setError: SetError
): Promise<void> {
  if (!window.llama) {
    console.warn(
      "[useLlama] setSystemPrompt called but window.llama not available"
    );
    return;
  }
  try {
    await window.llama.setSystemPrompt(prompt, tools);
  } catch (err) {
    console.error("[useLlama] setSystemPrompt failed:", err);
    setError(errorText(err));
  }
}

export async function getSystemPrompt(): Promise<string | null> {
  if (!window.llama) {
    console.warn(
      "[useLlama] getSystemPrompt called but window.llama not available"
    );
    return null;
  }
  try {
    const result = await window.llama.getSystemPrompt();
    if (result.success && result.prompt) {
      return result.prompt;
    }
    return null;
  } catch (err) {
    console.error("[useLlama] getSystemPrompt failed:", err);
    return null;
  }
}
