import { afterEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { PairingStore, PAIRING_TTL_MS } from "./pairing";
import { isAllowedRemote, localAddresses, wakeMacs } from "./network";

const dirs: string[] = [];
function tmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-pairing-"));
  dirs.push(dir);
  return path.join(dir, "phone-gateway.json");
}
afterEach(() => {
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

describe("PairingStore", () => {
  it("pairs a phone with a one-time code, then knows its token", () => {
    const file = tmpFile();
    const store = new PairingStore(file);
    const { token } = store.createPairingToken();
    const device = store.authenticate(token, "Pixel 10 Pro XL");
    expect(device?.name).toBe("Pixel 10 Pro XL");
    // The same token keeps working for that phone, without a new pairing
    expect(store.authenticate(token, "Pixel 10 Pro XL")?.id).toBe(device?.id);
    expect(store.get().devices).toHaveLength(1);
    // Only a hash is stored
    expect(fs.readFileSync(file, "utf8")).not.toContain(token);
    // And it survives a restart
    expect(new PairingStore(file).authenticate(token, "x")?.id).toBe(
      device?.id
    );
  });

  it("refuses unknown and expired tokens", () => {
    let now = 1_000_000;
    const store = new PairingStore(tmpFile(), () => now);
    expect(store.authenticate("not-a-real-token-at-all", "x")).toBeNull();
    const { token } = store.createPairingToken();
    now += PAIRING_TTL_MS + 1;
    expect(store.authenticate(token, "x")).toBeNull();
  });

  it("stops a revoked phone's token", () => {
    const store = new PairingStore(tmpFile());
    const { token } = store.createPairingToken();
    const device = store.authenticate(token, "Pixel")!;
    expect(store.revoke(device.id)).toBe(true);
    expect(store.authenticate(token, "Pixel")).toBeNull();
  });

  it("starts off, on the default port, with chat sync on", () => {
    const c = new PairingStore(tmpFile()).get();
    expect(c).toMatchObject({
      enabled: false,
      port: 8765,
      syncChats: true,
      devices: [],
    });
  });
});

describe("network", () => {
  it("answers only home, Tailscale and local addresses", () => {
    for (const a of [
      "192.168.1.20",
      "10.0.0.5",
      "172.20.1.1",
      "100.101.102.103",
      "127.0.0.1",
      "::1",
      "::ffff:192.168.1.9",
      "fd7a:115c:a1e0::1",
    ]) {
      expect(isAllowedRemote(a), a).toBe(true);
    }
    for (const a of [
      "8.8.8.8",
      "100.128.0.1",
      "172.32.0.1",
      "2001:4860::1",
      undefined,
    ]) {
      expect(isAllowedRemote(a), String(a)).toBe(false);
    }
  });

  const ifaces = {
    "Wi-Fi": [
      {
        address: "192.168.1.20",
        family: "IPv4",
        internal: false,
        mac: "aa:bb:cc:00:00:01",
        netmask: "",
        cidr: null,
      },
    ],
    Ethernet: [
      {
        address: "192.168.1.21",
        family: "IPv4",
        internal: false,
        mac: "aa:bb:cc:00:00:02",
        netmask: "",
        cidr: null,
      },
    ],
    Tailscale: [
      {
        address: "100.90.1.2",
        family: "IPv4",
        internal: false,
        mac: "00:00:00:00:00:00",
        netmask: "",
        cidr: null,
      },
    ],
    "vEthernet (WSL)": [
      {
        address: "172.25.0.1",
        family: "IPv4",
        internal: false,
        mac: "aa:bb:cc:00:00:03",
        netmask: "",
        cidr: null,
      },
    ],
  } as unknown as ReturnType<typeof os.networkInterfaces>;

  it("lists home addresses first, then virtual adapters and Tailscale", () => {
    expect(localAddresses(ifaces).map((a) => a.address)).toEqual([
      "192.168.1.20",
      "192.168.1.21",
      "172.25.0.1",
      "100.90.1.2",
    ]);
  });

  it("offers wired MACs first for Wake-on-LAN, no virtual ones", () => {
    expect(wakeMacs(ifaces)).toEqual([
      "AA:BB:CC:00:00:02",
      "AA:BB:CC:00:00:01",
    ]);
  });
});
