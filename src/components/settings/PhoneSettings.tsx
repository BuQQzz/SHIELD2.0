/**
 * Settings › Phone: the SHIELD Android app. Turn the gateway on, pair a
 * phone by scanning a QR code, see and unpair phones, and choose whether
 * the phone sees desktop chats. Off by default; nothing listens on the
 * network until it's turned on.
 */
import { useCallback, useEffect, useState } from "react";
import { Smartphone, QrCode, Trash2, RefreshCw, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { PhoneGatewayInfo, PhonePairing } from "@/types/electron";
import { tailscaleNote } from "@/phone/tailscaleNote";

const api = () => window.electronAPI?.phone;

function when(iso?: string): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function PhoneSettings() {
  const [info, setInfo] = useState<PhoneGatewayInfo | null>(null);
  const [pairing, setPairing] = useState<PhonePairing | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [startingTailscale, setStartingTailscale] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    const next = await api()?.info();
    if (next) setInfo(next);
  }, []);

  useEffect(() => {
    void refresh();
    // Connected phones come and go; a light poll keeps the list honest
    const timer = setInterval(() => {
      void refresh();
      setNow(Date.now());
    }, 3000);
    return () => clearInterval(timer);
  }, [refresh]);

  // A paired phone shows up in the list: the code is used, so hide it
  const deviceCount = info?.devices.length ?? 0;
  const [countAtPairing, setCountAtPairing] = useState(0);
  useEffect(() => {
    if (pairing && deviceCount > countAtPairing) setPairing(null);
  }, [pairing, deviceCount, countAtPairing]);

  if (!api()) return null;

  const setEnabled = async (enabled: boolean) => {
    setBusy(true);
    setError("");
    const next = await api()!.setEnabled(enabled);
    setInfo(next);
    if (!enabled) setPairing(null);
    if (enabled && next.error) setError(next.error);
    setBusy(false);
  };

  const pair = async (address?: string) => {
    setError("");
    const result = await api()!.createPairing(address);
    if ("uri" in result) {
      setCountAtPairing(deviceCount);
      setPairing(result);
    } else {
      setError(result.error);
    }
  };

  const startTailscale = async () => {
    setStartingTailscale(true);
    try {
      setInfo(await api()!.startTailscale());
    } finally {
      setStartingTailscale(false);
    }
  };

  const expired = pairing ? pairing.expiresAt <= now : false;
  const note = info ? tailscaleNote(info.tailscale) : null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-muted-foreground" />
          <div>
            <Label htmlFor="phone-enabled">Use SHIELD from your phone</Label>
            <p className="mt-1 text-xs text-muted-foreground">
              Chat with the model loaded here from the SHIELD Android app, at
              home or over Tailscale. Only your home network, Tailscale and this
              PC can connect. Keeps this PC from sleeping while it's on.
            </p>
          </div>
        </div>
        <Switch
          id="phone-enabled"
          checked={info?.enabled ?? false}
          disabled={busy || !info}
          onCheckedChange={(v) => void setEnabled(v)}
        />
      </div>

      {(error || info?.error) && (
        <p className="text-xs text-destructive">{error || info?.error}</p>
      )}

      {info?.enabled && info.running && (
        <>
          <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  info.tailscale === "running"
                    ? "bg-emerald-500"
                    : note?.problem
                      ? "bg-amber-500"
                      : "bg-muted-foreground/40"
                }`}
              />
              <span className={note ? "text-muted-foreground" : ""}>
                {note?.text ??
                  "Tailscale is connected, so your phone can reach this PC away from home."}
              </span>
            </div>
            {note?.action && (
              <Button
                size="sm"
                variant="outline"
                disabled={startingTailscale}
                onClick={() => void startTailscale()}
              >
                {startingTailscale && (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                )}
                {startingTailscale ? "Starting…" : note.action}
              </Button>
            )}
            {info.tailscale === "missing" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void window.electronAPI?.system?.openExternal(
                    "https://tailscale.com/download"
                  )
                }
              >
                Get Tailscale
              </Button>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">Pair a phone</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void pair(pairing?.host)}
              >
                {pairing ? (
                  <RefreshCw className="mr-1 h-3.5 w-3.5" />
                ) : (
                  <QrCode className="mr-1 h-3.5 w-3.5" />
                )}
                {pairing ? "New code" : "Show pairing code"}
              </Button>
            </div>
            {pairing && (
              <div className="flex gap-4 rounded-md border p-3">
                <img
                  src={pairing.qr}
                  alt="Pairing QR code"
                  className={`h-40 w-40 rounded bg-white p-1 ${expired ? "opacity-20" : ""}`}
                />
                <div className="min-w-0 space-y-2 text-xs text-muted-foreground">
                  <p>
                    In the SHIELD app, tap{" "}
                    <span className="font-medium text-foreground">Pair</span>{" "}
                    and scan this code. It works once, for 10 minutes.
                  </p>
                  {expired ? (
                    <p className="text-destructive">
                      This code expired. Make a new one.
                    </p>
                  ) : (
                    <p>
                      Expires in{" "}
                      {Math.max(
                        0,
                        Math.ceil((pairing.expiresAt - now) / 60000)
                      )}{" "}
                      min.
                    </p>
                  )}
                  <p>
                    The phone connects to{" "}
                    <span className="font-mono text-foreground">
                      {pairing.host}:{info.port}
                    </span>
                  </p>
                  {info.addresses.length > 1 && (
                    <label className="flex items-center gap-1">
                      Address:
                      <select
                        className="rounded border bg-background px-1 py-0.5 text-foreground"
                        value={pairing.host}
                        onChange={(e) => void pair(e.target.value)}
                      >
                        {info.addresses.map((a) => (
                          <option key={a.address} value={a.address}>
                            {a.address} (
                            {a.kind === "tailscale" ? "Tailscale" : a.interface}
                            )
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <span className="text-sm font-medium">Paired phones</span>
            {info.devices.length === 0 ? (
              <p className="text-xs text-muted-foreground">None yet.</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {info.devices.map((d) => (
                  <li
                    key={d.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate">{d.name}</span>
                        {d.connected && (
                          <span className="rounded bg-emerald-500/15 px-1.5 text-xs text-emerald-600">
                            {d.via === "tailscale"
                              ? "connected over Tailscale"
                              : "connected"}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Paired {when(d.pairedAt)} · last seen{" "}
                        {when(d.lastSeenAt)}
                      </p>
                    </div>
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Unpair this phone"
                      onClick={async () => setInfo(await api()!.revoke(d.id))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-between">
            <div>
              <Label htmlFor="phone-sync">
                Show desktop chats on the phone
              </Label>
              <p className="mt-1 text-xs text-muted-foreground">
                Off: the phone sees only chats started on the phone.
              </p>
            </div>
            <Switch
              id="phone-sync"
              checked={info.syncChats}
              onCheckedChange={async (v) =>
                setInfo(await api()!.setSyncChats(v))
              }
            />
          </div>
        </>
      )}
    </div>
  );
}
