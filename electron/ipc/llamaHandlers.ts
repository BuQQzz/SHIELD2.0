import { ipcMain, BrowserWindow } from "electron";
import { getModelRuntime } from "../../src/services/ModelRuntime.js";
import { registerAgentHandlers } from "./llama/agentHandlers.js";
import { registerChatHandlers } from "./llama/chatHandlers.js";

/**
 * Register all Llama.cpp related IPC handlers
 * @param getMainWindow - Getter function that returns the current main window
 */
export function registerLlamaHandlers(
  getMainWindow: () => BrowserWindow | null
) {
  // Routes each model to node-llama-cpp or a SHIELD-managed llama-server
  const llamaService = getModelRuntime();

  // Initialize llama
  ipcMain.handle("llama:initialize", async () => {
    try {
      await llamaService.initialize();
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Load a model
  ipcMain.handle("llama:loadModel", async (_event, config) => {
    try {
      const result = await llamaService.loadModel(config);
      // Held back for lack of memory: the renderer asks the user
      if (result.memory) return { success: false, memory: result.memory };
      return { success: true, warning: result.warning };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // How full the context window is, for the composer's context ring
  ipcMain.handle("llama:getContextUsage", async () => {
    return { success: true, context: await llamaService.getContextUsage() };
  });

  // What is filling the context window, for the context panel
  ipcMain.handle("llama:getContextBreakdown", async () => {
    try {
      return {
        success: true,
        breakdown: await llamaService.getContextBreakdown(),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // The sampling a library model's file (or SHIELD's catalog) recommends
  ipcMain.handle(
    "llama:getRecommendedSampling",
    async (_event, modelId: string) => {
      try {
        return {
          success: true,
          sampling: await llamaService.getRecommendedSampling(modelId),
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
        };
      }
    }
  );

  // Context sizes for a library model and how much stays on the GPU
  ipcMain.handle("llama:getContextPlan", async (_event, modelId: string) => {
    try {
      return {
        success: true,
        plan: await llamaService.getContextPlan(modelId),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Get model info
  ipcMain.handle("llama:getModelInfo", async () => {
    try {
      const info = llamaService.getModelInfo();
      return { success: true, info };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  // Check if model is loaded
  ipcMain.handle("llama:isModelLoaded", async () => {
    try {
      const loaded = llamaService.isModelLoaded();
      return { success: true, loaded };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  });

  registerChatHandlers(llamaService, getMainWindow);
  registerAgentHandlers(llamaService, getMainWindow);

  return llamaService;
}
