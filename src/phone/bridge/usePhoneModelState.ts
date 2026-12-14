/** The model the phones see: loaded, loading (with a load a phone asked for), or none */

import { useEffect, useState } from "react";
import type { ModelState, PcFrame } from "../../../electron/gateway/protocol";

import { phone, type PhoneBridgeProps } from "./bridgeTypes";

export interface PhoneLoad {
  modelId: string;
  requestId: string;
  started: boolean;
}

/**
 * Follows a load the phone asked for and tells the phones how it went;
 * keeps the gateway's model state current. Returns how to start one.
 */
export function usePhoneModelState(
  props: PhoneBridgeProps,
  reply: (frame: PcFrame, connectionId?: string) => void
) {
  /** A load the phone asked for, until it ends */
  const [phoneLoad, setPhoneLoad] = useState<PhoneLoad | null>(null);

  const loadingName = phoneLoad
    ? props.models.find((m) => m.id === phoneLoad.modelId)?.name
    : undefined;
  const modelState: ModelState = props.isModelLoading
    ? {
        state: "loading",
        ...(phoneLoad && loadingName
          ? { model: { id: phoneLoad.modelId, name: loadingName } }
          : {}),
      }
    : props.isModelLoaded && props.model
      ? {
          state: "loaded",
          model: {
            id: props.model.id,
            name: props.model.name,
            ...(props.model.remote ? { remote: true } : {}),
          },
        }
      : { state: "none" };

  // A load the phone started: once it is under way and then over, tell the
  // phones how it went when it didn't end with that model loaded
  const { isModelLoading, isModelLoaded, loadError, lowMemory } = props;
  const loadedId = props.model?.id;
  useEffect(() => {
    if (!phoneLoad) return;
    if (isModelLoading) {
      if (!phoneLoad.started) setPhoneLoad({ ...phoneLoad, started: true });
      return;
    }
    if (lowMemory) {
      reply({
        type: "model.status",
        requestId: phoneLoad.requestId,
        state: "failed",
        error:
          "The PC is low on free memory for that model. Confirm on the desktop to load it anyway.",
      });
      setPhoneLoad(null);
      return;
    }
    if (!phoneLoad.started) return;
    if (!(isModelLoaded && loadedId === phoneLoad.modelId)) {
      reply({
        type: "model.status",
        requestId: phoneLoad.requestId,
        state: "failed",
        error:
          loadError ?? "The model didn't load. Check SHIELD on the desktop.",
      });
    }
    setPhoneLoad(null);
  }, [
    phoneLoad,
    isModelLoading,
    isModelLoaded,
    loadedId,
    loadError,
    lowMemory,
    reply,
  ]);

  // A load that never starts (the desktop refused it before loading)
  useEffect(() => {
    if (!phoneLoad || phoneLoad.started) return;
    const timer = setTimeout(() => {
      reply({
        type: "model.status",
        requestId: phoneLoad.requestId,
        state: "failed",
        error: "The PC didn't start loading that model.",
      });
      setPhoneLoad(null);
    }, 10_000);
    return () => clearTimeout(timer);
  }, [phoneLoad, reply]);
  const modelKey = JSON.stringify(modelState);
  useEffect(() => {
    phone()?.setState({ model: JSON.parse(modelKey) as ModelState });
  }, [modelKey]);
  return setPhoneLoad;
}
