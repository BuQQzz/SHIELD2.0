import { app, ipcMain } from "electron";
import { ACTIVE_CATALOG, BUNDLED_CATALOG } from "../../src/config/models.js";
import { ProfileStore } from "../services/profiles/ProfileStore.js";

const failure = (error: unknown) => ({
  success: false as const,
  error: error instanceof Error ? error.message : "Unknown error",
});

/**
 * Model profile updates (Settings › Runtime): status, check GitHub for a
 * newer profiles/models.json, keep it for the next start, undo, restart.
 */
export function registerProfileHandlers(dir: string): ProfileStore {
  const store = new ProfileStore(dir, BUNDLED_CATALOG, ACTIVE_CATALOG);

  ipcMain.handle("profiles:status", () => {
    try {
      return { success: true, status: store.status() };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("profiles:check", async () => {
    try {
      return { success: true, check: await store.check() };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("profiles:apply", () => {
    try {
      store.apply();
      return { success: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("profiles:rollback", () => {
    try {
      store.rollback();
      return { success: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("profiles:restart", () => {
    app.relaunch();
    app.quit();
  });

  return store;
}
