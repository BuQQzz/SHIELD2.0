/**
 * Model profile updates on disk (main process only)
 *
 * "Check for model updates" fetches profiles/models.json from SHIELD's main
 * branch: a plain GET, nothing sent, only when the user clicks. A copy that
 * passes the full check and is newer is kept in memory until the user
 * applies it; then it is written to <userData>/profiles/models.json, the
 * copy it replaces kept as models.previous.json for Undo. The app reads the
 * stored file once, at startup (profileStartup.ts), so a change applies on
 * the next start and never under a running chat.
 */

import fs from "fs";
import path from "path";
import {
  chooseCatalog,
  describeChanges,
} from "../../../src/config/profileCatalog.js";
import {
  checkProfileCatalog,
  type ProfileCatalog,
} from "../../../src/config/profileSchema.js";
import type {
  ProfileCheck,
  ProfileStatus,
} from "../../../src/types/profiles.js";

export const FEED_URL =
  "https://raw.githubusercontent.com/BuQQzz/SHIELD2.0/main/profiles/models.json";

/**
 * SHIELD_PROFILE_FEED points the check at another copy, to try a catalog
 * change before it is merged (docs/MODEL_PROFILES.md)
 */
const feedUrl = () => process.env.SHIELD_PROFILE_FEED || FEED_URL;

/** The real file is ~40 KB; anything this large is not it */
const MAX_BYTES = 2_000_000;

export type FetchText = (url: string) => Promise<string>;

/** GET the feed, with a timeout and a size cap */
export const fetchFeed: FetchText = async (url) => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for the model list`);
  }
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error("The model list is too large");
  return text;
};

/** The stored update, parsed but not checked, or null when there is none */
export function readStoredFile(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[Profiles] Could not read ${file}:`, error);
    }
    return null;
  }
}

export class ProfileStore {
  readonly current: string;
  readonly previous: string;
  private fetched: ProfileCatalog | null = null;

  constructor(
    dir: string,
    private readonly bundled: ProfileCatalog,
    /** What this run uses (chosen at startup) */
    private readonly active: {
      catalog: ProfileCatalog;
      source: "bundled" | "update";
      note?: string;
    },
    private readonly fetchText: FetchText = fetchFeed
  ) {
    this.current = path.join(dir, "models.json");
    this.previous = path.join(dir, "models.previous.json");
  }

  /** What the next start will use, from what is on disk now */
  private next() {
    return chooseCatalog(this.bundled, readStoredFile(this.current));
  }

  status(): ProfileStatus {
    const next = this.next();
    const changed =
      next.source !== this.active.source ||
      next.catalog.catalogVersion !== this.active.catalog.catalogVersion;
    const before = fs.existsSync(this.previous)
      ? chooseCatalog(this.bundled, readStoredFile(this.previous))
      : null;
    return {
      bundledVersion: this.bundled.catalogVersion,
      activeVersion: this.active.catalog.catalogVersion,
      activeSource: this.active.source,
      ...(changed && { pendingVersion: next.catalog.catalogVersion }),
      ...(next.source === "update" && {
        rollbackTo:
          before?.source === "update"
            ? before.catalog.catalogVersion
            : ("built-in" as const),
      }),
      ...(this.active.note && { note: this.active.note }),
    };
  }

  /** Fetch the feed and say whether it is newer than what the next start uses */
  async check(): Promise<ProfileCheck> {
    this.fetched = null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await this.fetchText(feedUrl()));
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error("The model list on GitHub is not valid JSON");
      }
      throw error;
    }
    const result = checkProfileCatalog(parsed);
    if (!result.ok) {
      throw new Error(
        `The model list on GitHub does not pass SHIELD's check (${result.errors[0]}). This version of SHIELD may be too old for it.`
      );
    }
    const base = this.next().catalog;
    const upToDate = result.catalog.catalogVersion <= base.catalogVersion;
    if (!upToDate) this.fetched = result.catalog;
    return {
      catalogVersion: result.catalog.catalogVersion,
      upToDate,
      ...(!upToDate && { changes: describeChanges(base, result.catalog) }),
    };
  }

  /** Store the checked update for the next start, keeping the one it replaces */
  apply(): void {
    if (!this.fetched) throw new Error("Check for updates first");
    fs.mkdirSync(path.dirname(this.current), { recursive: true });
    const tmp = `${this.current}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.fetched, null, 2));
    if (fs.existsSync(this.current)) fs.renameSync(this.current, this.previous);
    fs.renameSync(tmp, this.current);
    this.fetched = null;
  }

  /**
   * Go back one step for the next start: to the update before this one, or
   * to the built-in catalog. The one undone becomes the step to go back to
   */
  rollback(): void {
    if (!fs.existsSync(this.current)) throw new Error("No update to undo");
    const tmp = `${this.current}.undo`;
    fs.renameSync(this.current, tmp);
    if (fs.existsSync(this.previous))
      fs.renameSync(this.previous, this.current);
    fs.renameSync(tmp, this.previous);
    this.fetched = null;
  }
}
