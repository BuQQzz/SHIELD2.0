/**
 * Model profile updates (Settings › Runtime): the newer profiles/models.json
 * SHIELD can fetch from GitHub, applied on the next start
 */

import type { CatalogChanges } from "../config/profileCatalog";

/**
 * Where the startup code leaves the downloaded catalog for
 * src/config/models.ts: the main process sets it from disk
 * (electron/setup/profileStartup.ts), the preload exposes the same value
 * to the window
 */
export const PROFILE_UPDATE_GLOBAL = "__SHIELD_PROFILE_UPDATE__";

export interface ProfileStatus {
  /** The catalog version built into this app */
  bundledVersion: number;
  /** The catalog version this run uses */
  activeVersion: number;
  activeSource: "bundled" | "update";
  /** The version the next start will use, when it differs from this run's */
  pendingVersion?: number;
  /** What Undo would go back to: a version number, or "built-in" */
  rollbackTo?: number | "built-in";
  /** Why a downloaded update is not in use, when it is not */
  note?: string;
}

export interface ProfileCheck {
  /** The version on GitHub */
  catalogVersion: number;
  /** True when it is not newer than what this app has */
  upToDate: boolean;
  changes?: CatalogChanges;
}
