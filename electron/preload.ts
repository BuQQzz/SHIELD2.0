// What the page can call in the main process. Each group of calls lives in
// electron/bridge/; Vite bundles them into this one preload script, which the
// sandbox lets load nothing but "electron".
import { contextBridge, ipcRenderer } from "electron";
import { PROFILE_UPDATE_GLOBAL } from "../src/types/profiles";
import { llamaAPI } from "./bridge/llamaApi";
import { conversationAPI, providersAPI } from "./bridge/conversationApi";
import {
  exportAPI,
  settingsAPI,
  settingsPersistenceAPI,
  webSearchAPI,
} from "./bridge/settingsApi";
import { mcpAPI } from "./bridge/mcpApi";
import {
  autoUpdateAPI,
  connectorsAPI,
  modelDownloadAPI,
  phoneAPI,
  profilesAPI,
  runtimeAPI,
  systemAPI,
} from "./bridge/serviceApis";

export type { ChatOptions, LlamaAPI, ModelConfig } from "./bridge/llamaApi";
export type { ConversationAPI } from "./bridge/conversationApi";

contextBridge.exposeInMainWorld("llama", llamaAPI);
contextBridge.exposeInMainWorld("providers", providersAPI);
contextBridge.exposeInMainWorld("conversations", conversationAPI);

// The downloaded model profiles main read at startup, for src/config/models.ts
// (electron/setup/profileStartup.ts). Read before the page's own scripts run
const profileUpdate: unknown = ipcRenderer.sendSync("profiles:startup");
if (profileUpdate) {
  contextBridge.exposeInMainWorld(PROFILE_UPDATE_GLOBAL, profileUpdate);
}

contextBridge.exposeInMainWorld("electronAPI", {
  settings: settingsAPI,
  settingsPersistence: settingsPersistenceAPI,
  export: exportAPI,
  webSearch: webSearchAPI,
  mcp: mcpAPI,
  modelDownload: modelDownloadAPI,
  runtime: runtimeAPI,
  profiles: profilesAPI,
  system: systemAPI,
  autoUpdate: autoUpdateAPI,
  connectors: connectorsAPI,
  phone: phoneAPI,
});

// Log that preload executed successfully
console.log(
  "[preload] window.llama, window.conversations, window.electronAPI (settings, export, webSearch, mcp, autoUpdate) exposed successfully"
);
