import { useMemo, useState } from "react";
import { AlertTriangle, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConnectors } from "./connectors/connectorsApi";

import { CatalogCard } from "./connectors/CatalogCard";

import { ConnectorCard } from "./connectors/ConnectorCard";

import { ManualDialog } from "./connectors/ManualDialog";

export function ConnectorsSection({ contextSize }: { contextSize?: number }) {
  const { catalog, connectors, canSaveSecrets } = useConnectors();
  const [manualOpen, setManualOpen] = useState(false);

  const added = useMemo(
    () => new Set(connectors.map((c) => c.catalogId).filter(Boolean)),
    [connectors]
  );
  const available = catalog.filter((entry) => !added.has(entry.id));
  const toolTokens = connectors
    .filter((c) => c.state === "connected")
    .reduce((sum, c) => sum + c.toolTokens, 0);

  return (
    <div className="space-y-8">
      {!canSaveSecrets && (
        <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm text-amber-600 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          This system has no keyring to encrypt sign-ins with, so SHIELD keeps
          them only until it closes. You will sign in again next time.
        </p>
      )}

      {connectors.length > 0 && (
        <section>
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-sm font-medium">Connected services</h2>
            {toolTokens > 0 && (
              <span className="text-xs text-muted-foreground">
                Their tools use about {toolTokens.toLocaleString()} tokens of
                every request
                {contextSize
                  ? ` (${Math.round((toolTokens / contextSize) * 100)}% of the model's ${Math.round(contextSize / 1024)}K window)`
                  : ""}
              </span>
            )}
          </div>
          <div className="space-y-3">
            {connectors.map((connector) => (
              <ConnectorCard key={connector.id} connector={connector} />
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-medium">Add a service</h2>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setManualOpen(true)}
            className="gap-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            Add your own server
          </Button>
        </div>
        {available.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Every service in the list is added.
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {available.map((entry) => (
              <CatalogCard key={entry.id} entry={entry} />
            ))}
          </div>
        )}
      </section>

      <ManualDialog open={manualOpen} onOpenChange={setManualOpen} />
    </div>
  );
}
