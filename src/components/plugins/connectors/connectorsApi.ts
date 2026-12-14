/** The connectors bridge, and the hook that keeps the list in step with it */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import type { CatalogEntry, ConnectorSummary } from "@/config/connectors";

export const api = () => window.electronAPI?.connectors;

/** The connectors and catalog, kept in step with the main process */
export function useConnectors() {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [connectors, setConnectors] = useState<ConnectorSummary[]>([]);
  const [canSaveSecrets, setCanSaveSecrets] = useState(true);

  const refresh = useCallback(async () => {
    const result = await api()?.list();
    if (result?.success) setConnectors(result.connectors);
  }, []);

  useEffect(() => {
    void api()
      ?.catalog()
      .then((result) => {
        if (!result?.success) return;
        setCatalog(result.catalog);
        setCanSaveSecrets(result.canSaveSecrets);
      });
    void refresh();
    return api()?.onChanged(() => void refresh());
  }, [refresh]);

  return { catalog, connectors, canSaveSecrets };
}

/** Shows a failed call's message; true when it worked */
export function report(
  result: { success: boolean; error?: string } | undefined
) {
  if (result && !result.success)
    toast.error(result.error ?? "Something went wrong");
  return Boolean(result?.success);
}
