/** A catalog connector the user can add */

import { useState } from "react";
import { ExternalLink, Loader2, Plug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CatalogEntry } from "@/config/connectors";

import { api, report } from "./connectorsApi";

export function CatalogCard({ entry }: { entry: CatalogEntry }) {
  const [busy, setBusy] = useState(false);
  const [askToken, setAskToken] = useState(false);
  const [token, setToken] = useState("");

  const connect = async () => {
    if (entry.auth === "token" && !token.trim()) {
      setAskToken(true);
      return;
    }
    setBusy(true);
    const result = await api()?.addFromCatalog(entry.id, token || undefined);
    setBusy(false);
    if (report(result)) {
      setToken("");
      setAskToken(false);
    }
  };

  return (
    <div className="rounded-2xl bg-background p-4 shadow-card">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-signal-soft">
          <Plug className="h-4 w-4 text-signal" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">{entry.name}</h3>
          <p className="text-xs text-muted-foreground">{entry.description}</p>
        </div>
        <Button size="sm" onClick={connect} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Connect"}
        </Button>
      </div>
      {entry.auth === "oauth" && busy && (
        <p className="mt-3 text-xs text-muted-foreground">
          Finish signing in in your browser, then come back here.
        </p>
      )}
      {askToken && entry.tokenHelp && (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-muted-foreground">
            {entry.tokenHelp.text}{" "}
            <button
              type="button"
              className="inline-flex items-center gap-0.5 text-signal hover:underline"
              onClick={() =>
                void window.electronAPI.system.openExternal(
                  entry.tokenHelp!.url
                )
              }
            >
              Create one <ExternalLink className="h-3 w-3" />
            </button>
          </p>
          <Input
            type="password"
            placeholder="Paste the token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void connect()}
            autoFocus
          />
        </div>
      )}
    </div>
  );
}
