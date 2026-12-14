/** IPC for the chat: sending messages, its history and system prompt, stopping a reply */

import { ipcMain, type BrowserWindow } from "electron";
import { isThinkingLevel } from "../../../src/config/thinking.js";
import type { getModelRuntime } from "../../../src/services/ModelRuntime.js";
import type { ToolDefinition } from "../../../src/types/prompts.js";
import type { RescueAction } from "../../../src/services/llamaServer/rescue.js";

type ModelRuntime = ReturnType<typeof getModelRuntime>;

/** Sending, stopping and steering the open chat */
export function registerChatHandlers(
  llamaService: ModelRuntime,
  getMainWindow: () => BrowserWindow | null
) {
  // Send a chat message
  ipcMain.handle("llama:chat", async (_event, message, options) => {
    try {
      const response = await llamaService.chat(message, options);
      return {
        success: true,
        response,
        stats: llamaService.getLastStats(),
        context: await llamaService.getContextUsage(),
        summary: llamaService.getLastSummary(),
        capsule: llamaService.getLastCapsule(),
        served: llamaService.getLastServedBy(),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Send a streaming chat message
  ipcMain.handle("llama:chatStreaming", async (_event, message, options) => {
    // To a hosted model the message is the user's, on its way out: the log
    // keeps its size only
    console.log(
      llamaService.isHosted()
        ? `[IPC] chatStreaming called (${message.length} characters)`
        : `[IPC] chatStreaming called with message: ${message.substring(0, 50)}`
    );
    console.log("[IPC] Options:", JSON.stringify(options));

    try {
      const mainWindow = getMainWindow();
      console.log("[IPC] mainWindow exists:", !!mainWindow);

      const response = await llamaService.chatStreaming(
        message,
        (token) => {
          // The page that asked is gone (renderer crash): stop generating
          // instead of logging a send error for each of up to 8k tokens
          if (mainWindow && mainWindow.webContents.isCrashed()) {
            llamaService.stopGeneration();
            return;
          }
          // Send token to renderer
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("llama:token", token);
          }
        },
        {
          ...options,
          // Summarising, reading and writing as they happen, for the live
          // status line and the context ring
          onProgress: (progress) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send("llama:progress", progress);
            }
          },
        }
      );

      return {
        success: true,
        response,
        stats: llamaService.getLastStats(),
        context: await llamaService.getContextUsage(),
        summary: llamaService.getLastSummary(),
        capsule: llamaService.getLastCapsule(),
        served: llamaService.getLastServedBy(),
      };
    } catch (error) {
      console.error("[IPC] chatStreaming error:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Clear chat history
  ipcMain.handle("llama:clearHistory", async () => {
    try {
      llamaService.clearHistory();
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Set chat history
  ipcMain.handle("llama:setChatHistory", async (_event, messages) => {
    try {
      llamaService.setChatHistory(messages);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Stop generation
  ipcMain.handle("llama:stopGeneration", async () => {
    try {
      llamaService.stopGeneration();
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // A request that looks stuck: how long it has run, and what to do about it
  ipcMain.handle("llama:requestStatus", async () => ({
    success: true,
    status: llamaService.requestStatus(),
  }));

  ipcMain.handle("llama:rescue", async (_event, action: RescueAction) => {
    if (!["nudge", "skip", "restart"].includes(action)) {
      return { success: false, error: `Unknown action ${String(action)}` };
    }
    return { success: true, cutOff: llamaService.rescue(action) };
  });

  // How long the model thinks (config/thinking.ts)
  ipcMain.handle("llama:setThinkingLevel", (_event, level: unknown) => {
    if (!isThinkingLevel(level)) {
      return { success: false, error: "Unknown thinking level" };
    }
    llamaService.setThinkingLevel(level);
    return { success: true };
  });

  // Set system prompt
  ipcMain.handle(
    "llama:setSystemPrompt",
    async (_event, prompt: string, tools?: ToolDefinition[]) => {
      try {
        await llamaService.applySystemPrompt(prompt, tools);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
        };
      }
    }
  );

  // Get system prompt
  ipcMain.handle("llama:getSystemPrompt", async () => {
    try {
      const prompt = llamaService.getSystemPrompt();
      return { success: true, prompt };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Generate conversation title
  ipcMain.handle("llama:generateTitle", async (_event, userMessage: string) => {
    try {
      const title = await llamaService.generateTitle(userMessage);
      return { success: true, title };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });
}
