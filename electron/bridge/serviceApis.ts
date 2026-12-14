import { ipcRenderer } from "electron";
import type {
  AutoUpdateAPI,
  ConnectorsAPI,
  DownloadProgress,
  ModelDownloadAPI,
  PhoneAPI,
  RuntimeAPI,
  SystemAPI,
  UpdateInfo,
  UpdateProgress,
} from "../../src/types/electron";
import type { RuntimeProgress } from "../../src/types/runtime";
import type { ProfileCheck, ProfileStatus } from "../../src/types/profiles";

export const modelDownloadAPI: ModelDownloadAPI = {
  download: (modelId) => ipcRenderer.invoke("model:download", modelId),
  cancel: (modelId) => ipcRenderer.invoke("model:cancel", modelId),
  getProgress: (modelId) => ipcRenderer.invoke("model:get-progress", modelId),
  getActiveDownloads: () => ipcRenderer.invoke("model:get-active-downloads"),
  listInstalled: () => ipcRenderer.invoke("model:list-installed"),
  isInstalled: (modelId) => ipcRenderer.invoke("model:is-installed", modelId),
  delete: (modelId) => ipcRenderer.invoke("model:delete", modelId),
  getDiskSpace: () => ipcRenderer.invoke("model:get-disk-space"),
  getHardware: () => ipcRenderer.invoke("model:get-hardware"),
  onProgress: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: DownloadProgress
    ) => {
      console.log(
        "[preload] Download progress received:",
        progress.modelId,
        progress.status,
        progress.progress
      );
      callback(progress);
    };
    ipcRenderer.on("model:download-progress", handler);
    // Return cleanup function
    return () => {
      ipcRenderer.removeListener("model:download-progress", handler);
    };
  },
  setHfToken: (token) => ipcRenderer.invoke("model:set-hf-token", token),
};

export const systemAPI: SystemAPI = {
  selectDirectory: () => ipcRenderer.invoke("system:select-directory"),
  openExternal: (url: string) =>
    ipcRenderer.invoke("system:open-external", url),
};

export const autoUpdateAPI: AutoUpdateAPI = {
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  downloadUpdate: () => ipcRenderer.invoke("download-update"),
  installUpdate: () => ipcRenderer.invoke("install-update"),
  getAppVersion: () => ipcRenderer.invoke("get-app-version"),
  onUpdateAvailable: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, info: UpdateInfo) =>
      callback(info);
    ipcRenderer.on("update-available", handler);
    return () => ipcRenderer.removeListener("update-available", handler);
  },
  onUpdateNotAvailable: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      info: { version: string }
    ) => callback(info);
    ipcRenderer.on("update-not-available", handler);
    return () => ipcRenderer.removeListener("update-not-available", handler);
  },
  onUpdateDownloading: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: UpdateProgress
    ) => callback(progress);
    ipcRenderer.on("update-download-progress", handler);
    return () =>
      ipcRenderer.removeListener("update-download-progress", handler);
  },
  onUpdateDownloaded: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, info: UpdateInfo) =>
      callback(info);
    ipcRenderer.on("update-downloaded", handler);
    return () => ipcRenderer.removeListener("update-downloaded", handler);
  },
  onUpdateError: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      error: { message: string }
    ) => callback(error);
    ipcRenderer.on("update-error", handler);
    return () => ipcRenderer.removeListener("update-error", handler);
  },
};

export const runtimeAPI: RuntimeAPI = {
  status: () => ipcRenderer.invoke("runtime:status"),
  latest: (variant) => ipcRenderer.invoke("runtime:latest", variant),
  install: (variant) => ipcRenderer.invoke("runtime:install", variant),
  cancel: () => ipcRenderer.invoke("runtime:cancel"),
  rollback: () => ipcRenderer.invoke("runtime:rollback"),
  onProgress: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: RuntimeProgress
    ) => callback(progress);
    ipcRenderer.on("runtime:progress", handler);
    return () => ipcRenderer.removeListener("runtime:progress", handler);
  },
};

export const connectorsAPI: ConnectorsAPI = {
  catalog: () => ipcRenderer.invoke("connectors:catalog"),
  list: () => ipcRenderer.invoke("connectors:list"),
  addFromCatalog: (catalogId, token) =>
    ipcRenderer.invoke("connectors:add-catalog", catalogId, token),
  addManual: (input) => ipcRenderer.invoke("connectors:add-manual", input),
  connect: (id) => ipcRenderer.invoke("connectors:connect", id),
  setEnabled: (id, enabled) =>
    ipcRenderer.invoke("connectors:set-enabled", id, enabled),
  setToolEnabled: (id, tool, enabled) =>
    ipcRenderer.invoke("connectors:set-tool-enabled", id, tool, enabled),
  signOut: (id) => ipcRenderer.invoke("connectors:sign-out", id),
  remove: (id) => ipcRenderer.invoke("connectors:remove", id),
  onChanged: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("connectors:changed", handler);
    return () => ipcRenderer.removeListener("connectors:changed", handler);
  },
};

export const phoneAPI: PhoneAPI = {
  info: () => ipcRenderer.invoke("gateway:info"),
  setEnabled: (enabled) => ipcRenderer.invoke("gateway:set-enabled", enabled),
  setSyncChats: (syncChats) =>
    ipcRenderer.invoke("gateway:set-sync-chats", syncChats),
  createPairing: (address) =>
    ipcRenderer.invoke("gateway:create-pairing", address),
  revoke: (deviceId) => ipcRenderer.invoke("gateway:revoke", deviceId),
  startTailscale: () => ipcRenderer.invoke("gateway:start-tailscale"),
  ready: (ready) => ipcRenderer.send("gateway:ready", ready),
  send: (frame, connectionId) =>
    ipcRenderer.send("gateway:frame", frame, connectionId),
  setState: (state) => ipcRenderer.send("gateway:state", state),
  onRequest: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      frame: Parameters<Parameters<PhoneAPI["onRequest"]>[0]>[0],
      connectionId: string
    ) => callback(frame, connectionId);
    ipcRenderer.on("gateway:request", handler);
    return () => ipcRenderer.removeListener("gateway:request", handler);
  },
};

export const profilesAPI = {
  status: (): Promise<{
    success: boolean;
    status?: ProfileStatus;
    error?: string;
  }> => ipcRenderer.invoke("profiles:status"),
  check: (): Promise<{
    success: boolean;
    check?: ProfileCheck;
    error?: string;
  }> => ipcRenderer.invoke("profiles:check"),
  apply: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("profiles:apply"),
  rollback: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("profiles:rollback"),
  restart: (): Promise<void> => ipcRenderer.invoke("profiles:restart"),
};
