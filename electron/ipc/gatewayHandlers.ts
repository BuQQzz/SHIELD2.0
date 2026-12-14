/**
 * The phone gateway's IPC: the desktop's Settings > Phone page (turn on,
 * pair, unpair) and the bridge the renderer uses to run phone turns.
 */
import os from "os";
import path from "path";
import { app, ipcMain, powerSaveBlocker, type BrowserWindow } from "electron";
import { ConversationStorageService } from "../services/ConversationStorageService.js";
import { ProjectStorageService } from "../services/ProjectStorageService.js";
import { GatewayServer, type RendererState } from "../gateway/GatewayServer.js";
import { PairingStore } from "../gateway/pairing.js";
import {
  getChat,
  knownFolders,
  listChats,
  listProjects,
} from "./gateway/chatQueries.js";
import { createPairing as newPairing } from "./gateway/pairingLink.js";
import { gatewayInfo } from "./gateway/gatewayInfo.js";
import { localAddresses, wakeMacs } from "../gateway/network.js";
import { TailscaleWatcher } from "../gateway/tailscale.js";
import { browseFolders } from "../gateway/folders.js";
import type {
  ChatGet,
  ChatsList,
  PcFrame,
  PhoneFrame,
} from "../gateway/protocol.js";

export type { PhoneGatewayInfo } from "./gateway/gatewayInfo.js";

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

  const createPairing = (address?: string) => newPairing(store, address);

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
    listChats: (req: ChatsList, syncChats: boolean) =>
      listChats(storage, req, syncChats),
    getChat: (req: ChatGet) => getChat(storage, req),
    listProjects: (requestId: string) => listProjects(projects, requestId),
    browseFolders: (req) =>
      browseFolders(req, () => knownFolders(projects, storage)),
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

  const info = () => gatewayInfo(store, server, tailscale);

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
