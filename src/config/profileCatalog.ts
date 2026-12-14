/**
 * Which model catalog the app runs with, and what an update changes
 *
 * The app bundles profiles/models.json. "Check for model updates"
 * (Settings › Runtime) can store a newer copy of the same file from GitHub;
 * the main process reads it at startup and hands the same copy to the
 * window, so both run with one catalog until the next restart. A stored
 * copy is used only when it passes the full check and is newer than the
 * bundled one: an app update that bundles a newer catalog wins over an
 * older download.
 */

import { checkProfileCatalog, type ProfileCatalog } from "./profileSchema";
import type { ModelMetadata } from "./models";

export { PROFILE_UPDATE_GLOBAL } from "../types/profiles";

export interface ActiveCatalog {
  catalog: ProfileCatalog;
  source: "bundled" | "update";
  /** Why a stored update was not used */
  note?: string;
}

/** The stored update when it is valid and newer, else the bundled catalog */
export function chooseCatalog(
  bundled: ProfileCatalog,
  stored: unknown
): ActiveCatalog {
  if (stored === undefined || stored === null) {
    return { catalog: bundled, source: "bundled" };
  }
  const result = checkProfileCatalog(stored);
  if (!result.ok) {
    return {
      catalog: bundled,
      source: "bundled",
      note: `The downloaded model profiles are not valid, so the built-in ones are used: ${result.errors[0]}`,
    };
  }
  if (result.catalog.catalogVersion <= bundled.catalogVersion) {
    return {
      catalog: bundled,
      source: "bundled",
      note: `The downloaded model profiles (version ${result.catalog.catalogVersion}) are not newer than the built-in ones (version ${bundled.catalogVersion}).`,
    };
  }
  return { catalog: result.catalog, source: "update" };
}

export interface CatalogChanges {
  added: string[];
  removed: string[];
  /** Models whose settings or files changed */
  changed: string[];
}

type Variant = Omit<ModelMetadata, "familyId" | "uri" | "size">;

const variantsOf = (catalog: ProfileCatalog) =>
  new Map<string, Variant>(
    catalog.families.flatMap((family) =>
      family.variants.map((v) => [v.id, v as Variant] as const)
    )
  );

/** A copy without notes, which explain values but change nothing */
function withoutNotes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNotes);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "notes")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, v]) => [key, withoutNotes(v)])
    );
  }
  return value;
}

/** The models an update adds, removes and changes, by display name */
export function describeChanges(
  current: ProfileCatalog,
  next: ProfileCatalog
): CatalogChanges {
  const before = variantsOf(current);
  const after = variantsOf(next);
  const changes: CatalogChanges = { added: [], removed: [], changed: [] };
  for (const [id, variant] of after) {
    const old = before.get(id);
    if (!old) changes.added.push(variant.displayName);
    else if (
      JSON.stringify(withoutNotes(old)) !==
      JSON.stringify(withoutNotes(variant))
    ) {
      changes.changed.push(variant.displayName);
    }
  }
  for (const [id, variant] of before) {
    if (!after.has(id)) changes.removed.push(variant.displayName);
  }
  return changes;
}
