/** The dialog for adding a connector by hand */

import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { splitArgs, type ManualConnectorInput } from "@/config/connectors";

import { api, report } from "./connectorsApi";

/** "KEY=value" lines into an object; lines without "=" are skipped */
function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return env;
}

export function ManualDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [kind, setKind] = useState<"remote" | "local">("remote");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [command, setCommand] = useState("");
  const [env, setEnv] = useState("");
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName("");
    setUrl("");
    setToken("");
    setCommand("");
    setEnv("");
  };

  const add = async () => {
    let input: ManualConnectorInput;
    if (kind === "remote") {
      input = { kind, name, url, token: token || undefined };
    } else {
      const [cmd = "", ...args] = splitArgs(command);
      input = { kind, name, command: cmd, args, env: parseEnv(env) };
    }
    setBusy(true);
    const result = await api()?.addManual(input);
    setBusy(false);
    if (report(result)) {
      reset();
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add your own server</DialogTitle>
          <DialogDescription>
            Any MCP server: an online one by its address, or one SHIELD starts
            on this PC.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm">
          {(
            [
              ["remote", "Online"],
              ["local", "On this PC"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setKind(value)}
              className={`flex-1 rounded-md px-3 py-1.5 transition-colors ${
                kind === value
                  ? "bg-background shadow-sm"
                  : "text-muted-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="connector-name">Name</Label>
            <Input
              id="connector-name"
              placeholder={kind === "remote" ? "My server" : "Git"}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          {kind === "remote" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="connector-url">Address</Label>
                <Input
                  id="connector-url"
                  placeholder="https://example.com/mcp"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="connector-token">Token (optional)</Label>
                <Input
                  id="connector-token"
                  type="password"
                  placeholder="Leave empty to sign in in the browser if it asks"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="connector-command">Command</Label>
                <Input
                  id="connector-command"
                  className="font-mono text-xs"
                  placeholder="npx -y @modelcontextprotocol/server-memory"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="connector-env">
                  Environment variables (optional, one KEY=value per line)
                </Label>
                <Textarea
                  id="connector-env"
                  className="font-mono text-xs"
                  rows={3}
                  value={env}
                  onChange={(e) => setEnv(e.target.value)}
                />
              </div>
              <p className="flex items-start gap-2 text-xs text-amber-600 dark:text-amber-400">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                SHIELD runs this command with your account's access. Add only
                servers you trust. Its tools ask before they run in Ask mode; in
                Auto only the ones that delete ask.
              </p>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={add} disabled={busy}>
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              "Add and connect"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
