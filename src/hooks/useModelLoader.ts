import { useEffect, useCallback, useRef } from "react";
import type { ModelOption } from "@/config/models";
import { isRuntimeAvailable } from "../config/models";
import { useSettingsStore } from "../store/settingsStore";
import { pickStartupModel } from "./startupModel";
import type { ModelSettings } from "../types/settings";

/** The user's choices for a model's load; absent = the profile's */
export function loadOptionsFor(
  model: ModelSettings,
  modelId: string
): { contextSize?: number; speculative?: "off" } {
  return {
    contextSize: model.contextByModel?.[modelId],
    ...(model.draftingOff?.includes(modelId) && { speculative: "off" }),
  };
}

const chosenLoadOptions = (modelId: string) =>
  loadOptionsFor(useSettingsStore.getState().settings.model, modelId);

interface UseModelLoaderProps {
  isInitialized: boolean;
  isModelLoaded: boolean;
  isLoading: boolean;
  currentModel: { id: string; name: string; uri: string } | null;
  currentModelId: string;
  loadModel: (model: {
    id: string;
    name: string;
    uri: string;
    contextSize?: number;
    speculative?: "off";
  }) => Promise<void>;
  setCurrentModelId: (id: string) => void;
  installedModels: ModelOption[]; // Add installed models prop
}

export function useModelLoader({
  isInitialized,
  isModelLoaded,
  isLoading,
  currentModel,
  currentModelId,
  loadModel,
  setCurrentModelId,
  installedModels,
}: UseModelLoaderProps) {
  // The saved per-model context choice has to be known before loading
  const settingsLoaded = useSettingsStore((state) => state.hasLoaded);
  // Once per session: a load that fails or is held back for lack of memory
  // leaves no model loaded, which would otherwise start the next attempt
  const startupDone = useRef(false);

  // At startup, select the last model. Load it only if the user asked for
  // that (Settings > Model); otherwise the chat offers it with one click.
  useEffect(() => {
    if (
      startupDone.current ||
      !settingsLoaded ||
      !isInitialized ||
      isModelLoaded ||
      isLoading ||
      currentModel ||
      installedModels.length === 0
    ) {
      return;
    }
    startupDone.current = true;

    const { model: modelSettings } = useSettingsStore.getState().settings;
    const startupModel = pickStartupModel(
      installedModels,
      modelSettings.lastModelId,
      currentModelId
    );
    if (!startupModel) {
      console.log("[App] No installed model SHIELD can run");
      return;
    }
    // The fallback may not be the model currentModelId names. Without this
    // the header showed "Select Model", the prompt used the generic family
    // and capabilities were missing, all for a loaded model.
    setCurrentModelId(startupModel.id);
    if (!modelSettings.loadOnStartup) {
      console.log(`[App] ${startupModel.displayName} selected, not loaded`);
      return;
    }

    console.log(
      `[App] Loading ${startupModel.displayName} (${startupModel.id}) at startup`
    );
    loadModel({
      id: startupModel.id,
      name: startupModel.name,
      uri: startupModel.uri,
      ...chosenLoadOptions(startupModel.id),
    }).catch((err) => {
      console.error("[App] Failed to load model at startup:", err);
    });
  }, [
    settingsLoaded,
    isInitialized,
    isModelLoaded,
    isLoading,
    currentModel,
    loadModel,
    currentModelId,
    setCurrentModelId,
    installedModels,
  ]);

  // Select the model that loaded. After a window reload the page adopts
  // the model the main process still holds, and without this the header,
  // the prompt's model family and the library would name another one.
  useEffect(() => {
    if (currentModel) setCurrentModelId(currentModel.id);
  }, [currentModel, setCurrentModelId]);

  // Remember the loaded model, so the next start offers it first. Not
  // before the saved settings are read: saving would write the defaults
  // over them, and an adopted model is known that early.
  const loadedId = isModelLoaded ? currentModel?.id : undefined;
  useEffect(() => {
    if (!loadedId || !settingsLoaded) return;
    const { settings, updateSettings } = useSettingsStore.getState();
    if (settings.model.lastModelId === loadedId) return;
    void updateSettings({
      model: { ...settings.model, lastModelId: loadedId },
    });
  }, [loadedId, settingsLoaded]);

  const handleModelSelect = useCallback(
    async (model: ModelOption) => {
      if (isLoading || !isRuntimeAvailable(model)) return;

      console.log("[App] Switching to model:", model.displayName);
      setCurrentModelId(model.id);

      try {
        await loadModel({
          id: model.id,
          name: model.name,
          uri: model.uri,
          ...chosenLoadOptions(model.id),
        });
        console.log("[App] Model switched successfully");
      } catch (err) {
        console.error("[App] Failed to switch model:", err);
      }
    },
    [isLoading, loadModel, setCurrentModelId]
  );

  return { handleModelSelect };
}
