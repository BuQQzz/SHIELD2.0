import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bundledJson from "../../../profiles/models.json";
import { chooseCatalog } from "../../../src/config/profileCatalog";
import {
  checkProfileCatalog,
  type ProfileCatalog,
} from "../../../src/config/profileSchema";
import { FEED_URL, ProfileStore } from "./ProfileStore";

const result = checkProfileCatalog(structuredClone(bundledJson));
if (!result.ok) throw new Error(result.errors.join("\n"));
const bundled = result.catalog;
const V = bundled.catalogVersion;

const version = (n: number): ProfileCatalog => ({
  ...structuredClone(bundled),
  catalogVersion: n,
});

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-profiles-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const fileVersion = (file: string) =>
  JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).catalogVersion;

/** A store as a start would make it: active = what is on disk now */
function startStore(feed: unknown) {
  const stored = fs.existsSync(path.join(dir, "models.json"))
    ? JSON.parse(fs.readFileSync(path.join(dir, "models.json"), "utf8"))
    : null;
  const fetchText = vi.fn(async () =>
    typeof feed === "string" ? feed : JSON.stringify(feed)
  );
  const store = new ProfileStore(
    dir,
    bundled,
    chooseCatalog(bundled, stored),
    fetchText
  );
  return { store, fetchText };
}

describe("ProfileStore", () => {
  it("starts on the built-in catalog with nothing to undo", () => {
    const { store } = startStore(version(V));
    expect(store.status()).toEqual({
      bundledVersion: V,
      activeVersion: V,
      activeSource: "bundled",
    });
  });

  it("reports up to date when GitHub has no newer version", async () => {
    const { store, fetchText } = startStore(version(V));
    expect(await store.check()).toEqual({ catalogVersion: V, upToDate: true });
    expect(fetchText).toHaveBeenCalledWith(FEED_URL);
    expect(() => store.apply()).toThrow(/Check for updates first/);
  });

  it("applies a newer version from the next start, then undoes it", async () => {
    const { store } = startStore(version(V + 1));
    const check = await store.check();
    expect(check).toMatchObject({ catalogVersion: V + 1, upToDate: false });
    expect(check.changes).toEqual({ added: [], removed: [], changed: [] });

    store.apply();
    expect(fileVersion("models.json")).toBe(V + 1);
    expect(store.status()).toMatchObject({
      activeVersion: V,
      pendingVersion: V + 1,
      rollbackTo: "built-in",
    });

    // After a restart it is in use
    const restarted = startStore(version(V + 1)).store;
    expect(restarted.status()).toEqual({
      bundledVersion: V,
      activeVersion: V + 1,
      activeSource: "update",
      rollbackTo: "built-in",
    });

    restarted.rollback();
    expect(fs.existsSync(path.join(dir, "models.json"))).toBe(false);
    expect(restarted.status()).toMatchObject({
      activeVersion: V + 1,
      pendingVersion: V,
    });
    expect(restarted.status().rollbackTo).toBeUndefined();
  });

  it("keeps the replaced update for undo", async () => {
    const first = startStore(version(V + 1)).store;
    await first.check();
    first.apply();
    const second = startStore(version(V + 2)).store;
    await second.check();
    second.apply();
    expect(fileVersion("models.json")).toBe(V + 2);
    expect(fileVersion("models.previous.json")).toBe(V + 1);
    expect(second.status().rollbackTo).toBe(V + 1);

    second.rollback();
    expect(fileVersion("models.json")).toBe(V + 1);
    expect(fileVersion("models.previous.json")).toBe(V + 2);
  });

  it("compares a check against the version the next start uses", async () => {
    const { store } = startStore(version(V + 1));
    await store.check();
    store.apply();
    // Same version again, before a restart: nothing newer
    expect(await store.check()).toMatchObject({ upToDate: true });
  });

  it("refuses a feed that is not JSON or does not pass the check", async () => {
    await expect(startStore("<html>").store.check()).rejects.toThrow(
      /not valid JSON/
    );
    const broken = { ...version(V + 1), families: [{ id: 1 }] };
    await expect(startStore(broken).store.check()).rejects.toThrow(
      /does not pass SHIELD's check/
    );
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("refuses to undo when there is no update", () => {
    expect(() => startStore(version(V)).store.rollback()).toThrow(
      /No update to undo/
    );
  });
});
