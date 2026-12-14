import { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ProfileCheck, ProfileStatus } from "@/types/profiles";

const list = (names: string[]) =>
  names.length <= 3
    ? names.join(", ")
    : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;

/** "adds X; changes Y, Z" */
function describeCheck(check: ProfileCheck): string {
  const parts = [
    check.changes?.added.length && `adds ${list(check.changes.added)}`,
    check.changes?.changed.length && `changes ${list(check.changes.changed)}`,
    check.changes?.removed.length && `removes ${list(check.changes.removed)}`,
  ].filter(Boolean);
  return parts.length ? parts.join("; ") : "updates notes only";
}

/**
 * Settings › Runtime › Model profiles: the settings each model runs with
 * (profiles/models.json). SHIELD fetches a newer copy from GitHub only when
 * the user checks; one in use applies from the next start.
 */
export function ProfileUpdates() {
  const [status, setStatus] = useState<ProfileStatus | null>(null);
  const [check, setCheck] = useState<ProfileCheck | null>(null);
  const [busy, setBusy] = useState<"check" | "apply" | "undo" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const result = await window.electronAPI.profiles.status();
    if (!result.success || !result.status) {
      setError(result.error ?? "Could not read the model profiles");
    } else setStatus(result.status);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (
    which: "check" | "apply" | "undo",
    action: () => Promise<{ success: boolean; error?: string }>
  ) => {
    setBusy(which);
    setError(null);
    const result = await action();
    setBusy(null);
    if (!result.success) setError(result.error ?? "Something went wrong");
    await refresh();
    return result.success;
  };

  const onCheck = () =>
    run("check", async () => {
      setCheck(null);
      const result = await window.electronAPI.profiles.check();
      if (result.check) setCheck(result.check);
      return result;
    });

  const onApply = async () => {
    if (await run("apply", window.electronAPI.profiles.apply)) setCheck(null);
  };

  const onUndo = async () => {
    if (await run("undo", window.electronAPI.profiles.rollback)) {
      setCheck(null);
    }
  };

  if (!status) return null;
  const restartNeeded = status.pendingVersion !== undefined;

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Model profiles</p>
      <p className="text-xs text-muted-foreground">
        Version {status.activeVersion}
        {status.activeSource === "update" ? ", downloaded" : ", built in"}. The
        settings each model runs with: context, GPU use, sampling. Checking
        fetches the list from SHIELD&apos;s GitHub; nothing is sent.
      </p>
      {status.note && (
        <p className="text-xs text-muted-foreground">{status.note}</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {check && !check.upToDate ? (
          <>
            <span className="text-xs">
              Version {check.catalogVersion} {describeCheck(check)}.
            </span>
            <Button
              type="button"
              size="sm"
              disabled={busy !== null}
              onClick={() => void onApply()}
            >
              <Download className="mr-1.5 h-3.5 w-3.5" />
              {busy === "apply" ? "Saving…" : "Use it"}
            </Button>
          </>
        ) : check ? (
          <span className="text-xs text-muted-foreground">
            No newer profiles (GitHub has version {check.catalogVersion}).
          </span>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy !== null}
            onClick={() => void onCheck()}
          >
            {busy === "check" ? "Checking…" : "Check for model updates"}
          </Button>
        )}
        {status.rollbackTo !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy !== null}
            onClick={() => void onUndo()}
          >
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
            Back to{" "}
            {status.rollbackTo === "built-in"
              ? "the built-in profiles"
              : `version ${status.rollbackTo}`}
          </Button>
        )}
      </div>

      {restartNeeded && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">
            Version {status.pendingVersion} applies when SHIELD restarts.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void window.electronAPI.profiles.restart()}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Restart now
          </Button>
        </div>
      )}

      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
