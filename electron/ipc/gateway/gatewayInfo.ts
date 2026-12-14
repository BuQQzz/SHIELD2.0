/** The Settings > Phone page's view of the gateway: addresses, paired phones, Tailscale */

import type { GatewayServer } from "../../gateway/GatewayServer.js";
import type { PairingStore } from "../../gateway/pairing.js";
import { localAddresses } from "../../gateway/network.js";
import type {
  TailscaleState,
  TailscaleWatcher,
} from "../../gateway/tailscale.js";

export interface PhoneGatewayInfo {
  enabled: boolean;
  running: boolean;
  port: number;
  error?: string;
  syncChats: boolean;
  addresses: {
    address: string;
    interface: string;
    kind: "lan" | "tailscale";
  }[];
  devices: {
    id: string;
    name: string;
    pairedAt: string;
    lastSeenAt?: string;
    connected: boolean;
    via?: "lan" | "tailscale";
  }[];
  /** Whether a phone can reach this PC away from home */
  tailscale: TailscaleState;
}

export function gatewayInfo(
  store: PairingStore,
  server: GatewayServer,
  tailscale: TailscaleWatcher
): PhoneGatewayInfo {
  const config = store.get();
  const status = server.status(config.port);
  const connected = new Map(
    status.connected.map((c) => [c.deviceId, c.remote])
  );
  // Tailscale hands out 100.64.0.0/10 and fd7a:115c:a1e0::/48
  const via = (remote: string): "lan" | "tailscale" =>
    /^(::ffff:)?100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(remote) ||
    remote.toLowerCase().startsWith("fd7a:115c:a1e0")
      ? "tailscale"
      : "lan";
  return {
    enabled: config.enabled,
    running: status.running,
    port: config.port,
    ...(status.error ? { error: status.error } : {}),
    syncChats: config.syncChats,
    addresses: localAddresses(),
    devices: config.devices.map((d) => ({
      id: d.id,
      name: d.name,
      pairedAt: d.pairedAt,
      ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}),
      connected: connected.has(d.id),
      ...(connected.has(d.id) ? { via: via(connected.get(d.id)!) } : {}),
    })),
    tailscale: tailscale.status.state,
  };
}
