/** The app's dialogs: Settings, low memory before a load, and switching models */

import { Suspense } from "react";
import { LazySettingsDialog } from "../components/lazy";
import { LowMemoryDialog } from "../components/models/LowMemoryDialog";
import { SwitchModelDialog } from "../components/chat/SwitchModelDialog";
import type { AppCore } from "./useAppCore";
import type { AppSetup } from "./useAppSetup";
import type { ModelSwitch } from "./useModelSwitch";

interface AppDialogsProps {
  core: AppCore;
  switcher: ModelSwitch;
  currentModelConfig: AppSetup["currentModelConfig"];
}

export function AppDialogs({
  core,
  switcher,
  currentModelConfig,
}: AppDialogsProps) {
  const {
    settingsOpen,
    setSettingsOpen,
    settingsFocus,
    setSettingsFocus,
    setSystemPrompt,
    modelOptions,
    currentModelId,
    memoryPrompt,
    confirmLowMemory,
    cancelLowMemory,
  } = core;
  const {
    pendingModel,
    setPendingModel,
    switchingModel,
    switchError,
    setSwitchError,
    switchWithHandoff,
    switchAnyway,
  } = switcher;
  return (
    <>
      <Suspense fallback={null}>
        <LazySettingsDialog
          open={settingsOpen}
          onOpenChange={(open) => {
            setSettingsOpen(open);
            if (!open) setSettingsFocus(undefined);
          }}
          focus={settingsFocus}
          onApplySystemPrompt={setSystemPrompt}
          currentModel={modelOptions.find((m) => m.id === currentModelId)}
        />
      </Suspense>

      <LowMemoryDialog
        prompt={memoryPrompt}
        onContinue={confirmLowMemory}
        onCancel={cancelLowMemory}
      />

      <SwitchModelDialog
        open={pendingModel !== null}
        fromModel={currentModelConfig?.displayName}
        toModel={pendingModel?.displayName}
        busy={switchingModel}
        error={switchError}
        onHandoff={() => void switchWithHandoff()}
        onSwitchAnyway={switchAnyway}
        onCancel={() => {
          setPendingModel(null);
          setSwitchError(null);
        }}
      />
    </>
  );
}
