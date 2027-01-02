/**
 * Model profiles: the shape of profiles/models.json, and its check
 *
 * Every local model SHIELD offers, and how it runs, is data in
 * profiles/models.json (docs/MODEL_PROFILES.md). The app bundles that file,
 * and may later read a newer copy of it, so nothing in it is trusted: each
 * field is named here with its type and range, unknown fields are refused,
 * and a file that fails any check is not used at all. A profile can only set
 * these fields; it never passes raw arguments to llama-server.
 */

import type { ModelFamilyEntry, ModelFile, ModelMetadata } from "./models";
import { bool, check, num, optional, str, type Spec } from "./specCheck";

/** The file format this build reads. A file with another major version is refused */
export const PROFILE_SCHEMA_VERSION = 1;

/** One variant as written in the file: what the app adds itself is left out */
export type VariantProfile = Omit<
  ModelMetadata,
  "uri" | "size" | "familyId" | "files"
> & {
  files: [ModelFile, ...ModelFile[]];
};

export interface FamilyProfile extends Omit<ModelFamilyEntry, "variants"> {
  /** Preferred first */
  variants: VariantProfile[];
  notes?: string[];
}

/** profiles/models.json */
export interface ProfileCatalog {
  schemaVersion: number;
  /** Raised with every change, so a newer copy can be told from an older one */
  catalogVersion: number;
  /** Loaded at startup when nothing else was chosen and it is installed */
  defaultModelId: string;
  families: FamilyProfile[];
  notes?: string[];
}

// ---------------------------------------------------------------------------
// The field specs
// ---------------------------------------------------------------------------

const notes = optional({ kind: "array", of: str() });

const MAX_CONTEXT = 1_048_576;

const SAMPLING: Spec = {
  kind: "object",
  fields: {
    temperature: num(0, 2, { optional: true }),
    topK: num(0, 1000, { integer: true, optional: true }),
    topP: num(0, 1, { optional: true }),
    repeatPenalty: num(0.5, 2, { optional: true }),
    minP: num(0, 1, { optional: true }),
  },
};

const PLACEMENT: Spec = {
  kind: "object",
  fields: {
    allLayersOnGpu: { kind: "literal", value: true },
    ubatchSize: num(1, 8192, { integer: true }),
    kvCacheType: optional(str({ values: ["q8_0"] })),
    cudaGraphs: optional({ kind: "literal", value: false }),
  },
};

/** SpeculativeDecoding; the draft fields only mean something for draft-mtp */
const SPECULATIVE: Spec = {
  kind: "object",
  fields: {
    type: str({ values: ["ngram-mod", "draft-mtp", "none"] }),
    draftMin: num(0, 16, { integer: true, optional: true }),
    draftMax: num(1, 16, { integer: true, optional: true }),
    pMin: num(0, 1, { optional: true }),
    draftCacheType: optional(str({ values: ["q4_0"] })),
    alsoFromText: optional({ kind: "literal", value: true }),
  },
};

const TIERS: Spec = optional({
  kind: "array",
  of: {
    kind: "object",
    fields: {
      minVramGB: num(1, 1024),
      contextSize: num(512, MAX_CONTEXT, { integer: true, optional: true }),
      serverPlacement: optional(PLACEMENT),
      speculative: optional(SPECULATIVE),
      notes: optional({ kind: "array", of: str() }),
    },
  },
});

/**
 * A bare GGUF file name: no folders and no "..", since it names the file on
 * disk when downloaded
 */
const GGUF_NAME = /^[\w-][\w.-]*\.gguf$/i;

const FILE: Spec = {
  kind: "object",
  fields: {
    name: str({ pattern: GGUF_NAME }),
    hfRepo: str({ pattern: /^[\w-][\w.-]*\/[\w-][\w.-]*$/ }),
    sizeBytes: num(1, 1e12, { integer: true }),
    minVRAM: num(0, 1024),
    aliases: optional({ kind: "array", of: str({ pattern: GGUF_NAME }) }),
    serverPlacement: optional(PLACEMENT),
    reasoningEffort: optional(str()),
    contextSize: num(512, MAX_CONTEXT, { integer: true, optional: true }),
    reasoningBudget: num(0, 1_000_000, { integer: true, optional: true }),
    speculative: optional(SPECULATIVE),
    tiers: TIERS,
    caution: optional(str()),
    notes,
  },
};

const RANGE: Spec = {
  kind: "object",
  fields: { min: num(0, 2), max: num(0, 2), default: num(0, 2) },
};

const CAPABILITIES: Spec = {
  kind: "object",
  fields: {
    toolCalling: bool(),
    complexReasoning: bool(),
    webSearch: bool(),
    structuredOutput: bool(),
    longContext: bool(),
    codeGeneration: bool(),
    multilingual: str({ values: ["excellent", "good", "basic"] }),
    temperatureRange: RANGE,
  },
};

const HARDWARE: Spec = {
  kind: "object",
  fields: {
    minVRAM: num(0, 1024),
    recommendedVRAM: num(0, 1024),
    minRAM: num(0, 4096),
    recommendedRAM: num(0, 4096),
  },
};

const ROLES = [
  "agent",
  "coding",
  "chat",
  "small",
  "long-context",
  "vision",
] as const;

const VARIANT: Spec = {
  kind: "object",
  fields: {
    id: str({ pattern: /^[a-z0-9][a-z0-9._-]*$/ }),
    name: str(),
    displayName: str(),
    description: str(),
    contextSize: num(512, MAX_CONTEXT, { integer: true }),
    capabilities: CAPABILITIES,
    hardware: HARDWARE,
    releaseDate: optional(str({ pattern: /^\d{4}-\d{2}$/ })),
    provider: str(),
    chatTemplate: str(),
    roles: { kind: "array", of: str({ values: ROLES }) },
    // "remote" models come from a provider, never from this file
    runtime: str({ values: ["llama-server", "prism-llama-server"] }),
    team: optional({
      kind: "object",
      fields: {
        fit: str({ values: ["good", "untested", "poor"] }),
        note: str(),
      },
    }),
    serverPlacement: optional(PLACEMENT),
    reasoningEffort: optional(str()),
    reasoningBudget: num(0, 1_000_000, { integer: true, optional: true }),
    presencePenalty: num(-2, 2, { optional: true }),
    speculative: optional(SPECULATIVE),
    tiers: TIERS,
    toolTemperatureCap: num(0, 2, { optional: true }),
    remindToRun: bool(true),
    nativeToolCalls: bool(true),
    files: { kind: "array", of: FILE, minItems: 1 },
    requiresAuth: bool(true),
    sampling: optional(SAMPLING),
    notes,
  },
};

const FAMILY: Spec = {
  kind: "object",
  fields: {
    id: str({ pattern: /^[a-z0-9][a-z0-9._-]*$/ }),
    name: str(),
    provider: str(),
    description: str(),
    variants: { kind: "array", of: VARIANT, minItems: 1 },
    notes,
  },
};

const CATALOG: Spec = {
  kind: "object",
  fields: {
    schemaVersion: num(1, 1000, { integer: true }),
    catalogVersion: num(1, Number.MAX_SAFE_INTEGER, { integer: true }),
    defaultModelId: str(),
    families: { kind: "array", of: FAMILY, minItems: 1 },
    notes,
  },
};

export type CatalogCheck =
  { ok: true; catalog: ProfileCatalog } | { ok: false; errors: string[] };

/**
 * Checks a parsed profiles/models.json: every field's type and range, no
 * unknown fields, unique variant ids, a default that exists, and a schema
 * version this build reads
 */
export function checkProfileCatalog(value: unknown): CatalogCheck {
  const errors: string[] = [];
  const version = (value as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (version !== PROFILE_SCHEMA_VERSION) {
    return {
      ok: false,
      errors: [
        `schemaVersion ${JSON.stringify(version)} is not one this SHIELD reads (${PROFILE_SCHEMA_VERSION})`,
      ],
    };
  }
  check(value, CATALOG, "", errors);
  if (errors.length > 0) return { ok: false, errors };

  const catalog = value as ProfileCatalog;
  const ids = catalog.families.flatMap((f) => f.variants.map((v) => v.id));
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) errors.push(`variant id "${id}" is used twice`);
    seen.add(id);
  }
  const familyIds = catalog.families.map((f) => f.id);
  if (new Set(familyIds).size !== familyIds.length) {
    errors.push("a family id is used twice");
  }
  if (!seen.has(catalog.defaultModelId)) {
    errors.push(`defaultModelId "${catalog.defaultModelId}" is not a variant`);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, catalog };
}
