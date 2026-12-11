/**
 * Which addresses may reach the gateway, and which of this PC's addresses a
 * phone can use. The gateway listens on every interface but only answers
 * the home network, Tailscale and this PC itself.
 */
import os from "os";
import net from "net";

function ipv4Parts(address: string): number[] | null {
  const v4 = address.startsWith("::ffff:") ? address.slice(7) : address;
  if (!net.isIPv4(v4)) return null;
  return v4.split(".").map(Number);
}

/** Private, link-local, loopback, or Tailscale (CGNAT 100.64.0.0/10) */
export function isAllowedRemote(address: string | undefined): boolean {
  if (!address) return false;
  const p = ipv4Parts(address);
  if (p) {
    const [a = 0, b = 0] = p;
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const v6 = address.toLowerCase();
  return (
    v6 === "::1" ||
    v6.startsWith("fe80:") || // link-local
    v6.startsWith("fc") ||
    v6.startsWith("fd") || // unique local, which includes Tailscale's fd7a:115c:a1e0::/48
    false
  );
}

export interface LocalAddress {
  address: string;
  interface: string;
  kind: "lan" | "tailscale";
}

type Interfaces = ReturnType<typeof os.networkInterfaces>;

/** IPv4 addresses a phone can reach this PC on, Wi-Fi/Ethernet first */
export function localAddresses(
  interfaces: Interfaces = os.networkInterfaces()
): LocalAddress[] {
  const found: LocalAddress[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const e of entries ?? []) {
      if (e.internal || e.family !== "IPv4") continue;
      const p = ipv4Parts(e.address);
      if (!p || !isAllowedRemote(e.address) || p[0] === 169) continue;
      const tailscale = p[0] === 100 || /tailscale/i.test(name);
      found.push({
        address: e.address,
        interface: name,
        kind: tailscale ? "tailscale" : "lan",
      });
    }
  }
  const rank = (a: LocalAddress) =>
    (a.kind === "tailscale" ? 10 : 0) +
    (/vEthernet|WSL|Hyper-V|VMware|VirtualBox|docker/i.test(a.interface)
      ? 5
      : 0);
  return found.sort((x, y) => rank(x) - rank(y));
}

/**
 * MAC addresses for Wake-on-LAN, wired first. Only adapters with a home
 * network address count; virtual and Tailscale adapters can't wake the PC.
 */
export function wakeMacs(
  interfaces: Interfaces = os.networkInterfaces()
): string[] {
  const macs: { mac: string; wired: boolean }[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (
      /vEthernet|WSL|Hyper-V|VMware|VirtualBox|docker|tailscale|loopback/i.test(
        name
      )
    )
      continue;
    for (const e of entries ?? []) {
      if (
        e.internal ||
        e.family !== "IPv4" ||
        !e.mac ||
        e.mac === "00:00:00:00:00:00"
      )
        continue;
      const p = ipv4Parts(e.address);
      if (!p || p[0] === 100 || !isAllowedRemote(e.address)) continue;
      const mac = e.mac.toUpperCase();
      if (!macs.some((m) => m.mac === mac)) {
        macs.push({
          mac,
          wired:
            /ethernet|^eth|^en/i.test(name) &&
            !/wi-?fi|wlan|wireless/i.test(name),
        });
      }
    }
  }
  return macs
    .sort((a, b) => Number(b.wired) - Number(a.wired))
    .map((m) => m.mac);
}
