/**
 * A small phone icon in the chat header, shown only while phone access is
 * on. Grey when all is well, a green dot while a phone is connected, an
 * amber dot when Tailscale is down so the phone can't connect away from
 * home. Opens a short status card with a fix and a link to Settings.
 */
import { Loader2, Smartphone } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { usePhoneStatus } from "@/hooks/usePhoneStatus";
import { tailscaleNote } from "@/phone/tailscaleNote";

interface PhoneStatusButtonProps {
  onOpenSettings?: () => void;
}

export function PhoneStatusButton({ onOpenSettings }: PhoneStatusButtonProps) {
  const { info, startTailscale, startingTailscale } = usePhoneStatus();
  if (!info?.enabled) return null;

  const connected = info.devices.filter((d) => d.connected);
  const note = tailscaleNote(info.tailscale);
  const down = !info.running;
  const dot =
    down || note?.problem
      ? "bg-amber-500"
      : connected.length > 0
        ? "bg-emerald-500"
        : null;
  const label = down
    ? "Phone access isn't working"
    : note?.problem
      ? "Phone: Tailscale isn't connected"
      : connected.length > 0
        ? `Phone connected: ${connected.map((d) => d.name).join(", ")}`
        : "Phone access is on";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={label}
          aria-label={label}
          className="relative rounded-md p-2 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <Smartphone className="h-[18px] w-[18px]" />
          {dot && (
            <span
              className={`absolute right-[7px] top-[7px] h-2 w-2 rounded-full ring-2 ring-background ${dot}`}
            />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 p-0">
        <div className="space-y-2 p-3 text-sm">
          <p className="font-medium">Phone</p>
          {down ? (
            <p className="text-xs text-destructive">
              {info.error ?? "The phone connection isn't running."}
            </p>
          ) : connected.length > 0 ? (
            connected.map((d) => (
              <p key={d.id} className="flex items-center gap-2 text-xs">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                <span className="truncate">{d.name}</span>
                <span className="text-muted-foreground">
                  {d.via === "tailscale" ? "over Tailscale" : "on home Wi-Fi"}
                </span>
              </p>
            ))
          ) : (
            <p className="text-xs text-muted-foreground">
              No phone connected right now.
            </p>
          )}
          {!down &&
            (note ? (
              <div className="space-y-2 rounded-md bg-muted/60 p-2">
                <p className="text-xs text-muted-foreground">{note.text}</p>
                {note.action && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={startingTailscale}
                    onClick={() => void startTailscale()}
                  >
                    {startingTailscale && (
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                    )}
                    {startingTailscale ? "Starting…" : note.action}
                  </Button>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Tailscale is connected, so your phone can reach this PC away
                from home.
              </p>
            ))}
        </div>
        {onOpenSettings && (
          <>
            <DropdownMenuSeparator className="my-0" />
            <DropdownMenuItem className="m-1 text-xs" onSelect={onOpenSettings}>
              Phone settings…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
