/**
 * The phone gateway's IPC: the desktop's Settings > Phone page (turn on,
 * pair, unpair) and the bridge the renderer uses to run phone turns.
 */
import os from "os";
import path from "path";
import { app, ipcMain, powerSaveBlocker, type BrowserWindow } from "electron";
import QRCode from "qrcode";
import { ConversationStorageService } from "../services/ConversationStorageService.js";
import { ProjectStorageService } from "../services/ProjectStorageService.js";
import { GatewayServer, type RendererState } from "../gateway/GatewayServer.js";
import { PairingStore } from "../gateway/pairing.js";
import { localAddresses, wakeMacs } from "../gateway/network.js";
import { TailscaleWatcher, type TailscaleState } from "../gateway/tailscale.js";
import { browseFolders, windowsDrives } from "../gateway/folders.js";
import type {
  ChatGet,
  ChatsList,
  PcFrame,
  PhoneFrame,
} from "../gateway/protocol.js";
import {
  listedFor,
  toChatSummary,
  toPhonePlan,
  toPhoneMessages,
  type SavedMessage,
} from "../../src/phone/chatView.js";

const PAGE = 50;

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

export function registerGatewayHandlers(getWindow: () => BrowserWindow | null) {
  const store = new PairingStore(
    path.join(app.getPath("userData"), "phone-gateway.json")
  );
  const storage = new ConversationStorageService();
  const projects = new ProjectStorageService(
    path.join(app.getPath("userData"), "projects.json")
  );
  /** The renderer's bridge is mounted and listening */
  let rendererReady = false;
  let awake: number | null = null;
  const tailscale = new TailscaleWatcher();

  /** A one-time pairing link and QR code: this PC's home address (or the one asked for), with Tailscale as the alternative */
  const createPairing = async (address?: string) => {
    const config = store.get();
    const addresses = localAddresses();
    const host =
      address && addresses.some((a) => a.address === address)
        ? address
        : addresses[0]?.address;
    if (!host)
      return {
        error:
          "This PC has no home network address. Connect it to Wi-Fi or Ethernet.",
      };
    const { token, expiresAt } = store.createPairingToken();
    const params = new URLSearchParams({
      host,
      port: String(config.port),
      token,
      name: os.hostname(),
    });
    const tailscale = addresses.find(
      (a) => a.kind === "tailscale" && a.address !== host
    );
    if (tailscale) params.set("alt", tailscale.address);
    const uri = `shield://pair?${params.toString()}`;
    const qr = await QRCode.toDataURL(uri, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 280,
    });
    return { uri, qr, host, expiresAt };
  };

  const server = new GatewayServer({
    store,
    pcName: os.hostname(),
    appVersion: app.getVersion(),
    wakeMacs: () => wakeMacs(),
    addresses: () => {
      const all = localAddresses();
      return {
        lan: all.filter((a) => a.kind === "lan").map((a) => a.address),
        tailscale: all
          .filter((a) => a.kind === "tailscale")
          .map((a) => a.address),
      };
    },
    toRenderer: (frame: PhoneFrame, connectionId: string) => {
      const win = getWindow();
      if (!win || win.isDestroyed() || !rendererReady) return false;
      win.webContents.send("gateway:request", frame, connectionId);
      return true;
    },
    listChats: async (req: ChatsList, syncChats: boolean): Promise<PcFrame> => {
      const { conversations } = await storage.listConversations();
      const q = req.query?.trim().toLowerCase();
      const items = conversations
        .filter((c) => listedFor(req, c))
        .filter((c) => syncChats || c.origin === "phone")
        .filter(
          (c) =>
            !q ||
            c.title.toLowerCase().includes(q) ||
            c.preview.toLowerCase().includes(q)
        );
      const start = req.cursor ? Math.max(0, Number(req.cursor) || 0) : 0;
      const limit = req.limit ?? PAGE;
      const page = items.slice(start, start + limit);
      const next =
        start + limit < items.length ? String(start + limit) : undefined;
      return {
        type: "chats",
        requestId: req.requestId,
        items: page.map(toChatSummary),
        ...(next ? { nextCursor: next } : {}),
      };
    },
    getChat: async (req: ChatGet): Promise<PcFrame> => {
      // The id names a file: nothing that could step out of the folder
      const conv =
        /^[\w.-]+$/.test(req.chatId) && !req.chatId.includes("..")
          ? (await storage.loadConversation(req.chatId)).conversation
          : undefined;
      if (!conv) {
        return {
          type: "error",
          requestId: req.requestId,
          code: "not_found",
          message: "That chat isn't on the desktop anymore.",
        };
      }
      const messages = toPhoneMessages(
        conv.messages as unknown as SavedMessage[]
      );
      const lastReply = [...messages]
        .reverse()
        .find((m) => m.role === "assistant");
      return {
        type: "chat",
        requestId: req.requestId,
        chat: toChatSummary({
          id: conv.id,
          title: conv.title,
          updatedAt: conv.updatedAt,
          origin: conv.origin,
          permissionMode: conv.permissionMode,
          kind: conv.kind,
          projectId: conv.projectId,
          folder: conv.folder,
          preview: lastReply?.text,
        }),
        messages,
        ...(conv.kind === "code" && toPhonePlan(conv.plan)
          ? { plan: toPhonePlan(conv.plan) }
          : {}),
      };
    },
    listProjects: async (requestId: string): Promise<PcFrame> => ({
      type: "projects",
      requestId,
      items: (await projects.list())
        .map((p) => ({
          id: p.id,
          name: p.name,
          ...(p.folder ? { folder: p.folder } : {}),
        }))
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
        ),
    }),
    browseFolders: (req) =>
      browseFolders(req, async () => {
        // Projects first, then the folders of recent sessions
        const known: { name: string; path: string }[] = [];
        for (const p of await projects.list())
          if (p.folder) known.push({ name: p.name, path: p.folder });
        const { conversations } = await storage.listConversations();
        for (const c of conversations)
          if (c.kind === "code" && c.folder)
            known.push({
              name: path.basename(c.folder) || c.folder,
              path: c.folder,
            });
        return {
          home: os.homedir(),
          drives: process.platform === "win32" ? await windowsDrives() : [],
          known: known.slice(0, 30),
        };
      }),
    createInvite: () => createPairing(),
  });

  // The PC must not sleep while a phone may need it
  const keepAwake = (on: boolean) => {
    if (on && awake === null)
      awake = powerSaveBlocker.start("prevent-app-suspension");
    if (!on && awake !== null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
  };

  const info = (): PhoneGatewayInfo => {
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
  };

  const apply = async () => {
    const config = store.get();
    if (config.enabled && !server.running) {
      try {
        await server.start(config.port);
      } catch (error) {
        console.error("[gateway] failed to start:", error);
      }
    } else if (!config.enabled && server.running) {
      await server.stop();
    }
    keepAwake(server.running);
    if (server.running) tailscale.watch();
    else tailscale.unwatch();
  };

  ipcMain.handle("gateway:info", () => info());

  ipcMain.handle("gateway:set-enabled", async (_e, enabled: boolean) => {
    store.update({ enabled: Boolean(enabled) });
    await apply();
    return info();
  });

  ipcMain.handle("gateway:set-sync-chats", (_e, syncChats: boolean) => {
    store.update({ syncChats: Boolean(syncChats) });
    return info();
  });

  /** A QR code for pairing a phone: address, port and a one-time token */
  ipcMain.handle("gateway:create-pairing", (_e, address?: string) =>
    createPairing(address)
  );

  /** Open or reconnect Tailscale so the phone can reach this PC away from home */
  ipcMain.handle("gateway:start-tailscale", async () => {
    await tailscale.start();
    return info();
  });

  ipcMain.handle("gateway:revoke", (_e, deviceId: string) => {
    store.revoke(deviceId);
    server.disconnectDevice(deviceId);
    return info();
  });

  // ── The renderer's bridge ──────────────────────────────────────────────

  ipcMain.on("gateway:ready", (_e, ready: boolean) => {
    rendererReady = Boolean(ready);
  });

  ipcMain.on("gateway:frame", (_e, frame: PcFrame, connectionId?: string) => {
    server.send(frame, connectionId);
  });

  ipcMain.on("gateway:state", (_e, change: Partial<RendererState>) => {
    server.setRendererState(change);
  });

  // A reload drops the renderer's bridge until it mounts again
  const watchWindow = () => {
    const win = getWindow();
    if (!win) return void setTimeout(watchWindow, 500);
    win.webContents.on("did-start-loading", () => {
      rendererReady = false;
    });
    win.on("closed", () => {
      rendererReady = false;
    });
  };
  watchWindow();

  void apply();

  return {
    shutdown: async () => {
      keepAwake(false);
      tailscale.unwatch();
      await server.stop();
    },
  };
}
