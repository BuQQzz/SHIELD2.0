/**
 * Reads the downloaded model profiles before anything loads the catalog
 *
 * main.ts imports this first, so it runs before src/config/models.ts
 * (imported through the IPC handlers) reads PROFILE_UPDATE_GLOBAL. It must
 * not import models.ts itself. The value is kept as read: the window gets
 * this same copy through the preload (profiles:startup), even after the
 * user applies a newer one, so main and window always run one catalog.
 */

import path from "path";
import { app, ipcMain } from "electron";
import { PROFILE_UPDATE_GLOBAL } from "../../src/types/profiles.js";
import { readStoredFile } from "../services/profiles/ProfileStore.js";

export const PROFILE_DIR = path.join(app.getPath("userData"), "profiles");

const stored = readStoredFile(path.join(PROFILE_DIR, "models.json"));
(globalThis as Record<string, unknown>)[PROFILE_UPDATE_GLOBAL] = stored;

ipcMain.on("profiles:startup", (event) => {
  event.returnValue = stored;
});
