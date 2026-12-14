/** An added connector: its state, tools and settings */

import { useState } from "react";
import { ChevronDown, Loader2, Plug, Terminal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { ConnectorSummary } from "@/config/connectors";

import { api, report } from "./connectorsApi";

function StateLine({ connector }: { connector: ConnectorSummary }) {
  const tools = connector.tools.length - connector.disabledTools.length;
  switch (connector.state) {
    case "connected":
      return (
        <span className="text-emerald-600 dark:text-emerald-400">
          Connected · {tools} tool{tools === 1 ? "" : "s"} on
        </span>
      );
    case "connecting":
      return <span>Connecting...</span>;
    case "signing-in":
      return <span>Waiting for you to sign in in the browser...</span>;
    case "needs-auth":
      return (
        <span className="text-amber-600 dark:text-amber-400">
          Needs you to sign in
        </span>
      );
    case "error":
      return (
        <span className="text-destructive">
          Could not connect{connector.error ? `: ${connector.error}` : ""}
        </span>
      );
    default:
      return <span>Off</span>;
  }
}

export function ConnectorCard({ connector }: { connector: ConnectorSummary }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const disabled = new Set(connector.disabledTools);
  const canConnect =
    connector.enabled &&
    (connector.state === "needs-auth" || connector.state === "error");
  const signedIn =
    connector.kind === "remote" &&
    connector.auth !== "none" &&
    connector.hasCredentials;

  const run = async (
    action: () => Promise<{ success: boolean; error?: string }> | undefined
  ) => {
    setBusy(true);
    report(await action());
    setBusy(false);
  };

  return (
    <div className="overflow-hidden rounded-2xl bg-background shadow-card">
      <div className="flex items-center gap-3 px-5 py-4">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-signal-soft">
          {connector.kind === "local" ? (
            <Terminal className="h-4 w-4 text-signal" />
          ) : (
            <Plug className="h-4 w-4 text-signal" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">{connector.name}</h3>
          <p className="truncate text-xs text-muted-foreground">
            <StateLine connector={connector} />
          </p>
          {connector.toolsLimited && connector.state === "connected" && (
            <p className="text-xs text-muted-foreground" data-tools-limited>
              SHIELD switched on {connector.toolsLimited.kept} of its{" "}
              {connector.toolsLimited.total} tools, reading tools first, so they
              fit the model&apos;s context window. Change which in the tool
              list.
            </p>
          )}
        </div>
        {canConnect && (
          <Button
            size="sm"
            onClick={() => run(() => api()?.connect(connector.id))}
            disabled={busy}
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : connector.state === "needs-auth" ? (
              "Sign in"
            ) : (
              "Retry"
            )}
          </Button>
        )}
        <Switch
          checked={connector.enabled}
          onCheckedChange={(enabled) =>
            void run(() => api()?.setEnabled(connector.id, enabled))
          }
          aria-label={`Use ${connector.name}`}
        />
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="rounded-md p-1 text-muted-foreground hover:bg-accent"
          aria-label="Details"
          aria-expanded={open}
        >
          <ChevronDown
            className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      {open && (
        <div className="space-y-4 bg-muted/30 px-5 py-4">
          <p className="break-all text-xs text-muted-foreground">
            {connector.kind === "remote"
              ? connector.url
              : [connector.command, ...connector.args].join(" ")}
          </p>

          {connector.tools.length > 0 ? (
            <div>
              <div className="mb-2 flex items-baseline justify-between">
                <Label className="text-xs">Tools the model may use</Label>
                <span className="text-xs text-muted-foreground">
                  ~{connector.toolTokens.toLocaleString()} tokens
                </span>
              </div>
              <ul className="space-y-1.5">
                {connector.tools.map((tool) => (
                  <li key={tool.name} className="flex items-start gap-3">
                    <Switch
                      className="mt-0.5"
                      checked={!disabled.has(tool.name)}
                      onCheckedChange={(on) =>
                        void api()?.setToolEnabled(connector.id, tool.name, on)
                      }
                      aria-label={tool.name}
                    />
                    <div className="min-w-0">
                      <span className="font-mono text-xs">{tool.name}</span>
                      {!tool.readOnly && (
                        <span className="ml-2 text-[10px] uppercase tracking-wide text-muted-foreground">
                          can change things
                        </span>
                      )}
                      {tool.description && (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {tool.description}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Its tools show here once it is connected.
            </p>
          )}

          <div className="flex gap-2">
            {signedIn && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => run(() => api()?.signOut(connector.id))}
              >
                Sign out
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 text-destructive"
              onClick={() => run(() => api()?.remove(connector.id))}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
