import { describe, expect, it } from "vitest";
import bundled from "../../profiles/models.json";
import { chooseCatalog, describeChanges } from "./profileCatalog";
import { checkProfileCatalog, type ProfileCatalog } from "./profileSchema";

const base = (): ProfileCatalog => {
  const result = checkProfileCatalog(structuredClone(bundled));
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return result.catalog;
};

/** The bundled catalog, one version on, with a change made by `edit` */
function newer(edit: (catalog: ProfileCatalog) => void = () => {}) {
  const catalog = structuredClone(base());
  catalog.catalogVersion += 1;
  edit(catalog);
  return catalog;
}

const variant = (catalog: ProfileCatalog, id: string) =>
  catalog.families
    .flatMap((family) => family.variants)
    .find((v) => v.id === id)!;

describe("chooseCatalog", () => {
  it("uses the bundled catalog when nothing was downloaded", () => {
    expect(chooseCatalog(base(), null)).toEqual({
      catalog: base(),
      source: "bundled",
    });
    expect(chooseCatalog(base(), undefined).source).toBe("bundled");
  });

  it("uses a downloaded catalog that is valid and newer", () => {
    const update = newer();
    const chosen = chooseCatalog(base(), update);
    expect(chosen.source).toBe("update");
    expect(chosen.catalog.catalogVersion).toBe(base().catalogVersion + 1);
    expect(chosen.note).toBeUndefined();
  });

  it("keeps the bundled catalog when the download is not newer", () => {
    const chosen = chooseCatalog(base(), structuredClone(bundled));
    expect(chosen.source).toBe("bundled");
    expect(chosen.note).toMatch(/not newer/);
  });

  it("keeps the bundled catalog when the download is not valid", () => {
    const update = newer() as unknown as Record<string, unknown>;
    update.families = "nope";
    const chosen = chooseCatalog(base(), update);
    expect(chosen.source).toBe("bundled");
    expect(chosen.note).toMatch(/not valid/);
    expect(chooseCatalog(base(), "garbage").source).toBe("bundled");
  });
});

describe("describeChanges", () => {
  it("names added, removed and changed models", () => {
    const update = newer((catalog) => {
      const [first, , , last] = catalog.families;
      first!.variants.push({
        ...structuredClone(first!.variants[0]!),
        id: "new-model",
        displayName: "New Model",
      });
      last!.variants = [];
      variant(catalog, "bonsai-2.5-27b").contextSize = 49152;
    });
    const removed = base().families[3]!.variants.map((v) => v.displayName);
    expect(describeChanges(base(), update)).toEqual({
      added: ["New Model"],
      removed,
      changed: [variant(base(), "bonsai-2.5-27b").displayName],
    });
  });

  it("does not count notes or key order as a change", () => {
    const update = newer((catalog) => {
      const bonsai = variant(catalog, "bonsai-2.5-27b");
      bonsai.notes = ["reworded"];
      bonsai.files[0].notes = [];
      const { id, ...rest } = bonsai;
      Object.keys(bonsai).forEach(
        (key) => delete (bonsai as Record<string, unknown>)[key]
      );
      Object.assign(bonsai, rest, { id });
    });
    expect(describeChanges(base(), update)).toEqual({
      added: [],
      removed: [],
      changed: [],
    });
  });
});
