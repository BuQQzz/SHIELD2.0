/**
 * Phone pairing: one-time pairing codes shown as a QR code, and the paired
 * phones' tokens. Only SHA-256 hashes of tokens are stored, so the file is
 * useless to someone who copies it.
 *
 * A pairing code is good for one phone and ten minutes. The phone's first
 * hello with it pairs that phone; from then on the same token is that
 * phone's key until it is revoked on the desktop.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";

export const PAIRING_TTL_MS = 10 * 60 * 1000;

export interface PairedDevice {
  id: string;
  name: string;
  tokenHash: string;
  pairedAt: string;
  lastSeenAt?: string;
}

interface PendingCode {
  tokenHash: string;
  expiresAt: number;
}

export interface GatewayConfig {
  enabled: boolean;
  port: number;
  /** On: phone and desktop share chats. Off: the desktop hides phone chats. */
  syncChats: boolean;
  devices: PairedDevice[];
}

export const DEFAULT_PORT = 8765;

const DEFAULT_CONFIG: GatewayConfig = {
  enabled: false,
  port: DEFAULT_PORT,
  syncChats: true,
  devices: [],
};

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** Compares two hex hashes without leaking where they differ */
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Names a key without revealing it: what the phone sends in auth */
export function keyId(tokenHash: string): string {
  return crypto
    .createHash("sha256")
    .update(`shield-key-id:${tokenHash}`)
    .digest("hex")
    .slice(0, 32);
}

/** Proves to a phone that this PC holds its key, for one nonce */
export function pcProof(tokenHash: string, nonce: string): string {
  return crypto
    .createHmac("sha256", Buffer.from(tokenHash, "hex"))
    .update(`shield-pc-proof:${nonce}`)
    .digest("hex");
}

export class PairingStore {
  private config: GatewayConfig;
  private pending: PendingCode[] = [];

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {
    this.config = PairingStore.read(file);
  }

  private static read(file: string): GatewayConfig {
    try {
      const raw = JSON.parse(
        fs.readFileSync(file, "utf8")
      ) as Partial<GatewayConfig>;
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        devices: Array.isArray(raw.devices) ? raw.devices : [],
      };
    } catch {
      return { ...DEFAULT_CONFIG, devices: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), {
      mode: 0o600,
    });
    fs.renameSync(tmp, this.file);
  }

  get(): GatewayConfig {
    return {
      ...this.config,
      devices: this.config.devices.map((d) => ({ ...d })),
    };
  }

  update(
    change: Partial<Pick<GatewayConfig, "enabled" | "port" | "syncChats">>
  ): GatewayConfig {
    this.config = { ...this.config, ...change };
    this.save();
    return this.get();
  }

  /** A new one-time pairing token, for the QR code */
  createPairingToken(): { token: string; expiresAt: number } {
    const token = crypto.randomBytes(24).toString("base64url");
    const expiresAt = this.now() + PAIRING_TTL_MS;
    this.prune();
    this.pending.push({ tokenHash: hashToken(token), expiresAt });
    return { token, expiresAt };
  }

  private prune(): void {
    const now = this.now();
    this.pending = this.pending.filter((p) => p.expiresAt > now);
  }

  /**
   * The device a hello's token belongs to: a paired phone, or a new one
   * when it is a live pairing code (which is used up). Null otherwise.
   */
  authenticate(token: string, deviceName: string): PairedDevice | null {
    const hash = hashToken(token);
    const known = this.config.devices.find((d) => sameHash(d.tokenHash, hash));
    if (known) {
      known.lastSeenAt = new Date(this.now()).toISOString();
      this.save();
      return { ...known };
    }
    this.prune();
    const code = this.pending.find((p) => sameHash(p.tokenHash, hash));
    if (!code) return null;
    this.pending = this.pending.filter((p) => p !== code);
    const device: PairedDevice = {
      id: crypto.randomUUID(),
      name: deviceName.slice(0, 80) || "Phone",
      tokenHash: hash,
      pairedAt: new Date(this.now()).toISOString(),
      lastSeenAt: new Date(this.now()).toISOString(),
    };
    this.config.devices.push(device);
    this.save();
    return { ...device };
  }

  /**
   * The proof for an auth frame: from a paired phone's key or a live
   * pairing code's. Null when this PC doesn't know the key.
   */
  proof(id: string, nonce: string): string | null {
    this.prune();
    const hashes = [
      ...this.config.devices.map((d) => d.tokenHash),
      ...this.pending.map((p) => p.tokenHash),
    ];
    const hash = hashes.find((h) => keyId(h) === id);
    return hash ? pcProof(hash, nonce) : null;
  }

  /** Unpairs a phone; its token stops working at once */
  revoke(deviceId: string): boolean {
    const before = this.config.devices.length;
    this.config.devices = this.config.devices.filter((d) => d.id !== deviceId);
    if (this.config.devices.length === before) return false;
    this.save();
    return true;
  }

  isPaired(deviceId: string): boolean {
    return this.config.devices.some((d) => d.id === deviceId);
  }
}
