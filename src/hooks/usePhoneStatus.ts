/**
 * The phone gateway's state for small status UI: whether it's on, which
 * phones are connected, and Tailscale. Polls lightly; the main process
 * caches Tailscale's state, so this costs an IPC round trip only.
 */
import { useCallback, useEffect, useState } from "react";
import type { PhoneGatewayInfo } from "@/types/electron";

export function usePhoneStatus(intervalMs = 5000) {
  const [info, setInfo] = useState<PhoneGatewayInfo | null>(null);
  const [startingTailscale, setStarting] = useState(false);

  const refresh = useCallback(async () => {
    const next = await window.electronAPI?.phone?.info();
    if (next) setInfo(next);
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);

  const startTailscale = useCallback(async () => {
    const api = window.electronAPI?.phone;
    if (!api) return;
    setStarting(true);
    try {
      setInfo(await api.startTailscale());
    } finally {
      setStarting(false);
    }
  }, []);

  return { info, setInfo, refresh, startTailscale, startingTailscale };
}
