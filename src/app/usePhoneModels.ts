/** The models the SHIELD phone app may switch to */

import { useMemo } from "react";
import { isRuntimeAvailable } from "../config/models";
import { parseModelSize } from "../phone/usePhoneBridge";
import { isRemoteModelId } from "../services/remote/remoteEndpoint";
import type { AppCore } from "./useAppCore";

export function usePhoneModels({
  installedModels,
  currentModel,
  modelOptions,
}: AppCore) {
  // What the phone may switch to: the installed models SHIELD can run, and
  // whatever is loaded now (a hosted model included)
  const phoneModels = useMemo(() => {
    const local = installedModels
      .filter((m) => isRuntimeAvailable(m))
      .map((m) => ({
        id: m.id,
        name: m.displayName,
        sizeBytes: parseModelSize(m.size),
      }));
    if (currentModel && !local.some((m) => m.id === currentModel.id)) {
      local.unshift({
        id: currentModel.id,
        name:
          modelOptions.find((m) => m.id === currentModel.id)?.displayName ??
          currentModel.name,
        sizeBytes: undefined,
        ...(isRemoteModelId(currentModel.id) ? { remote: true } : {}),
      });
    }
    return local;
  }, [installedModels, currentModel, modelOptions]);
  return phoneModels;
}
