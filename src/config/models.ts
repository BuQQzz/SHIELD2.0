/**
 * Model Library
 *
 * SHIELD ships a short, curated list: a few families, a few variants each.
 * The list and how each model runs are data, in profiles/models.json
 * (docs/MODEL_PROFILES.md); this module checks that file and gives the app
 * its types and lookups. A variant names exact GGUF files rather than a
 * machine-specific path, so it is found wherever it sits in the models
 * folder - SHIELD's own downloads, LM Studio's publisher/repo folders, or a
 * hand-arranged collection.
 */

import bundledProfiles from "../../profiles/models.json";
import type { SamplingValues } from "../services/modelSampling";
import { checkProfileCatalog, type ProfileCatalog } from "./profileSchema";
import {
  chooseCatalog,
  PROFILE_UPDATE_GLOBAL,
  type ActiveCatalog,
} from "./profileCatalog";

/**
 * Model Capabilities
 * Defines what features each model supports
 */
export interface ModelCapabilities {
  /** Supports structured tool calling (function calling) */
  toolCalling: boolean;
  /** Good at following complex instructions and reasoning */
  complexReasoning: boolean;
  /** Works well with web search integration */
  webSearch: boolean;
  /** Can follow strict output formats (JSON, XML) */
  structuredOutput: boolean;
  /** Supports longer context effectively */
  longContext: boolean;
  /** Good at code generation */
  codeGeneration: boolean;
  /** Multilingual support quality */
  multilingual: "excellent" | "good" | "basic";
  /** Recommended temperature range */
  temperatureRange: { min: number; max: number; default: number };
  /** Allow additional capability keys */
  [key: string]:
    | boolean
    | string
    | { min: number; max: number; default: number }
    | undefined;
}

/**
 * Hardware Requirements, in GB of VRAM / system RAM
 */
export interface HardwareRequirements {
  /** Below this the variant is not offered as an option */
  minVRAM: number;
  /** At or above this it runs well */
  recommendedVRAM: number;
  minRAM: number;
  recommendedRAM: number;
}

/** What a variant is for - shown as tags, used for filtering */
export type ModelRole =
  "agent" | "coding" | "chat" | "small" | "long-context" | "vision";

/**
 * The engine that runs a variant:
 * - llama-server: a SHIELD-managed llama.cpp server (Settings › Runtime
 *   installs one); `--fit` places the model, MoE experts in system RAM
 * - prism-llama-server: PrismML's llama.cpp fork, for the Bonsai low-bit
 *   formats (Q1_0, PQ2_0). SHIELD runs it like llama-server; the fork is a
 *   superset of upstream, so `SHIELD_LLAMA_SERVER` may point at either.
 * - remote: a hosted model reached through an OpenAI-compatible API with the
 *   user's own key (Settings > Providers). Not in the library: its models
 *   come from the provider, and what is said to one leaves this device.
 */
export type ModelRuntime = "llama-server" | "prism-llama-server" | "remote";

/** One downloadable GGUF file (one quantization) of a variant */
export interface ModelFile {
  /** Exact file name in the Hugging Face repo */
  name: string;
  /** Hugging Face repo, owner/name */
  hfRepo: string;
  sizeBytes: number;
  /** Smallest GPU (GB) this quantization is picked for */
  minVRAM: number;
  /** Other names the same weights are published under (e.g. LM Studio's) */
  aliases?: string[];
  /** Overrides the variant's serverPlacement for this quantization */
  serverPlacement?: ServerPlacement;
  /** Overrides the variant's reasoningEffort for this quantization */
  reasoningEffort?: string;
  /**
   * Overrides the variant's contextSize for this quantization: the window
   * loaded unless the user picked one
   */
  contextSize?: number;
  /**
   * llama-server only: most thinking tokens per reply (`--reasoning-budget`).
   * Past it the thought is closed and the model answers
   */
  reasoningBudget?: number;
  /** Overrides the variant's speculative decoding for this quantization */
  speculative?: SpeculativeDecoding;
  /** Settings for larger GPUs; see ModelTier */
  tiers?: ModelTier[];
  /**
   * Shown in the library when this file is the one picked for the user's
   * GPU: what to expect from a quantization squeezed past where it holds up
   */
  caution?: string;
  /** Why the values are what they are: measurements, dates, sources */
  notes?: string[];
}

/**
 * How llama-server drafts tokens ahead for the model to check (output is
 * unchanged; only speed):
 * - ngram-mod: from text already in the context, +65% on edits; the
 *   default, for any model
 * - draft-mtp: with the model's own multi-token-prediction head, for a
 *   GGUF that carries one (PrismML's `-mtp` files). Needs a runtime that
 *   lists draft-mtp; on one that does not, the server falls back to
 *   ngram-mod. Faster decode, slower prompt reading
 * - none: off
 */
export type SpeculativeDecoding =
  | { type: "ngram-mod" }
  | { type: "none" }
  | {
      type: "draft-mtp";
      /** Fewest tokens drafted per pass (`--spec-draft-n-min`, default 0) */
      draftMin?: number;
      /** Most tokens drafted per pass (`--spec-draft-n-max`, default 3) */
      draftMax?: number;
      /** Least draft probability kept (`--spec-draft-p-min`, default 0) */
      pMin?: number;
      /**
       * The draft head's own cache in 4 bits, for a small GPU: a wrong draft
       * costs a little time, never a wrong token
       */
      draftCacheType?: "q4_0";
      /** Draft from text already in the context too, as ngram-mod does */
      alsoFromText?: true;
    };

/**
 * Settings for GPUs with at least `minVramGB` of memory, over the entry it
 * sits in: the same file can take a larger window or bigger batches on a
 * 12 GB card than on an 8 GB one. Of an entry's tiers, the one with the
 * highest `minVramGB` the GPU meets applies.
 */
export interface ModelTier {
  /** GPU memory as sold, in GB (an 8 GB card reports 7.6 GiB: it counts as 8) */
  minVramGB: number;
  contextSize?: number;
  serverPlacement?: ServerPlacement;
  speculative?: SpeculativeDecoding;
  notes?: string[];
}

/** A catalog's sampling: the four request values, and the server's min-p */
export type CatalogSampling = Partial<SamplingValues> & {
  /**
   * `--min-p`: the server's default for requests, which do not send one.
   * llama.cpp's own default is 0.05
   */
  minP?: number;
};

/** A family's id in profiles/models.json ("qwen", "bonsai", ...) */
export type LibraryFamilyId = string;

/**
 * Model metadata for catalog and UI display - one variant of a family
 */
/**
 * How well a model runs an agent team (src/agents): "good" has been run as
 * one end to end, "untested" has not been shown to work or fail, "poor"
 * failed the check (the 8B called delegate with no role and gave up). A
 * model with no entry is "untested".
 */
export type TeamFit = "good" | "untested" | "poor";

export interface ModelTeamFit {
  fit: TeamFit;
  /** What was seen, in a sentence the user can read */
  note: string;
}

/**
 * Where llama-server puts a model, for one `--fit` misjudges: every layer
 * on the GPU, with smaller batches so the compute buffer fits beside them.
 * `--fit` kept moving Ternary Bonsai 2 27B's layers to the CPU on an 8 GB
 * GPU, even with room to spare: 2.8 tok/s at 64k, 8.2 at 24k; all on the
 * GPU at 24k with 512-token batches, 42.7 tok/s in 7.5 GB (2026-10-28).
 * With 2048-token batches it ran out of memory. A fixed placement fails at
 * load on a GPU too small for it, so hardware.minVRAM must cover it.
 */
export interface ServerPlacement {
  allLayersOnGpu: true;
  ubatchSize: number;
  /**
   * The KV cache in 8 bits instead of 16, about half the memory per token.
   * Qwen3.8 27B IQ1_M on 8 GB: 16k where 16 bits fit only 8k, and a fact in
   * the middle of 13,000 tokens of code was recalled exactly (2026-11-05).
   * Needs a recent llama-server: the Bonsai demo build (b1-73bfe6c) failed
   * with "unspecified launch failure" on a full window on sm_75; b12128,
   * the runtime installer's, did not.
   */
  kvCacheType?: "q8_0";
  /**
   * false: CUDA graphs off (GGML_CUDA_DISABLE_GRAPHS). With them, b12128
   * ran out of memory at cudaGraphInstantiate in 3 of 7 IQ1_M runs at
   * 8k; without, 0 of 8, at the same speed (2026-11-05)
   */
  cudaGraphs?: false;
}

export interface ModelMetadata {
  /** Stable identifier - stored in settings and conversations */
  id: string;
  familyId: LibraryFamilyId;
  /** Full model name */
  name: string;
  /** Display name for UI */
  displayName: string;
  /** Download URI of the preferred file (hf:owner/repo/file.gguf) */
  uri: string;
  /** Size of the preferred file, for display */
  size: string;
  /** Brief description */
  description: string;
  /** Context window loaded by default, in tokens */
  contextSize: number;
  /** Model capabilities */
  capabilities: ModelCapabilities;
  /** Hardware requirements */
  hardware: HardwareRequirements;
  /** Release date (YYYY-MM) */
  releaseDate?: string;
  /** Who makes it: "Alibaba", "Google", "PrismML", ... */
  provider: string;
  /** Chat template format (qwen, gemma, ...) */
  chatTemplate: string;
  roles: ModelRole[];
  runtime: ModelRuntime;
  /** How it does as the model of an agent team; see TeamFit */
  team?: ModelTeamFit;
  /** llama-server only: a fixed placement instead of `--fit` */
  serverPlacement?: ServerPlacement;
  /**
   * llama-server only: `reasoning_effort` sent with each request that
   * thinks, for a chat template that takes one (Bonsai 2's). "none" turns
   * thinking off for every reply instead
   */
  reasoningEffort?: string;
  /**
   * llama-server only: most thinking tokens per reply, for every file of the
   * variant (a file's own reasoningBudget wins)
   */
  reasoningBudget?: number;
  /**
   * llama-server only: `presence_penalty` sent with every request. Not part
   * of a GGUF's general.sampling, so it applies alongside the file's values
   */
  presencePenalty?: number;
  /** llama-server only: how the server drafts ahead; ngram-mod when unset */
  speculative?: SpeculativeDecoding;
  /** Settings for larger GPUs, for every file; see ModelTier */
  tiers?: ModelTier[];
  /**
   * The highest temperature its recommended sampling gets while tools are
   * available (modelSampling.TOOL_TEMPERATURE_CAP, 0.5, when unset)
   */
  toolTemperatureCap?: number;
  /**
   * Before a Code turn ends, ask the model once to run code it changed and
   * never ran (handlers/runReminder.ts). Bonsai 2 27B shipped untested
   * features (g28 step 17); a model that tests on its own leaves it off
   */
  remindToRun?: boolean;
  /**
   * llama-server only: tools go to the server as native function
   * definitions, and it holds each call to its schema with a grammar
   * (llamaServer/nativeCalls.ts) instead of the model writing SHIELD's text
   * form, which it could get wrong
   */
  nativeToolCalls?: boolean;
  /** Quantizations, best quality first */
  files: ModelFile[];
  /** Requires HuggingFace authentication (gated model) */
  requiresAuth?: boolean;
  /**
   * Sampling its makers recommend, for a model whose file does not say
   * (general.sampling in the GGUF comes first)
   */
  sampling?: CatalogSampling;
  /** Why the values are what they are: measurements, dates, sources */
  notes?: string[];
}

export interface ModelFamilyEntry {
  id: LibraryFamilyId;
  name: string;
  provider: ModelMetadata["provider"];
  description: string;
  /** Preferred first */
  variants: ModelMetadata[];
  notes?: string[];
}

/** An installed model as the app's pickers and hooks pass it around */
export interface ModelOption {
  id: string;
  name: string;
  displayName: string;
  uri: string;
  size: string;
  description: string;
  contextSize: number;
  capabilities?: ModelCapabilities;
  chatTemplate?: string;
  runtime: ModelRuntime;
  team?: ModelTeamFit;
  /** Set for a hosted model: where it runs, and what that provider keeps */
  cloud?: CloudModelInfo;
}

/** What the pickers show about a hosted model */
export interface CloudModelInfo {
  providerId: string;
  providerName: string;
  /** The provider holds requests to zero data retention (the user's choice) */
  zdrRequired: boolean;
  /** Every route for this model keeps no copy of a request */
  zdr?: boolean;
  /** The provider reports no zero-retention route at all for this model */
  noZdrRoute?: boolean;
  /** The user allowed this model even though there is no such route */
  zdrAllowed?: boolean;
  /** Why this model cannot be used under the provider's settings */
  blocked?: string;
  /**
   * Its requests ask for zero retention and the provider refuses any route
   * that keeps a copy: the provider requires it, and the user did not allow
   * this model without it (ModelRuntime sends the same)
   */
  zdrHeld?: boolean;
  /** The user shares their memory with this model although it is not held */
  memoryShared?: boolean;
}

/** The host's GPU memory and system RAM, in GB. null when unknown. */
export interface HardwareInfo {
  vramGB: number | null;
  ramGB: number | null;
}

// ---------------------------------------------------------------------------
// Helpers used to build the catalog
// ---------------------------------------------------------------------------

export function hfUri(file: ModelFile): string {
  return `hf:${file.hfRepo}/${file.name}`;
}

export function formatModelSize(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/** A family as the file writes it, with what the app derives added */
function buildFamilies(catalog: ProfileCatalog): ModelFamilyEntry[] {
  return catalog.families.map(({ variants, ...family }) => ({
    ...family,
    variants: variants.map((spec) => ({
      ...spec,
      familyId: family.id,
      uri: hfUri(spec.files[0]),
      size: formatModelSize(spec.files[0].sizeBytes),
    })),
  }));
}

/**
 * The bundled profiles/models.json, checked. A broken bundled file is a
 * build error, not something to run with: profileSchema.test.ts checks it
 */
function loadBundledCatalog(): ProfileCatalog {
  const result = checkProfileCatalog(bundledProfiles);
  if (!result.ok) {
    throw new Error(
      `profiles/models.json is not valid:\n${result.errors.join("\n")}`
    );
  }
  return result.catalog;
}

// ---------------------------------------------------------------------------
// The library: profiles/models.json (docs/MODEL_PROFILES.md)
// ---------------------------------------------------------------------------

/** The bundled catalog, for comparing an update against */
export const BUNDLED_CATALOG = loadBundledCatalog();

/**
 * The catalog this run uses: a downloaded update the startup code left in
 * PROFILE_UPDATE_GLOBAL when it is valid and newer, else the bundled one
 * (profileCatalog.ts)
 */
export const ACTIVE_CATALOG: ActiveCatalog = chooseCatalog(
  BUNDLED_CATALOG,
  (globalThis as Record<string, unknown>)[PROFILE_UPDATE_GLOBAL]
);
if (ACTIVE_CATALOG.note) console.warn(`[Models] ${ACTIVE_CATALOG.note}`);

const catalog = ACTIVE_CATALOG.catalog;

/** The catalog file's own version, raised with every change to it */
export const CATALOG_VERSION = catalog.catalogVersion;

export const MODEL_FAMILIES: ModelFamilyEntry[] = buildFamilies(catalog);

/** Every variant, in library order */
export const MODEL_CATALOG: ModelMetadata[] = MODEL_FAMILIES.flatMap(
  (family) => family.variants
);

/**
 * Loaded at startup when nothing else has been chosen and it is installed,
 * and suggested for Code (profiles/models.json, defaultModelId)
 */
export const DEFAULT_MODEL_ID = catalog.defaultModelId;

/**
 * Get model by ID from catalog
 */
export function getModelById(id: string): ModelMetadata | undefined {
  return MODEL_CATALOG.find((model) => model.id === id);
}

/** True for variants SHIELD can run today */
export function isRuntimeAvailable(model: Pick<ModelMetadata, "runtime">) {
  return model.runtime === "remote" || usesLlamaServer(model.runtime);
}

/** Whether a runtime is served by a SHIELD-managed llama-server process */
export function usesLlamaServer(runtime: ModelRuntime | undefined): boolean {
  return runtime === "llama-server" || runtime === "prism-llama-server";
}

/**
 * Whether a runtime can give each sub-agent a chat of its own (agent teams):
 * a llama-server, or a hosted model.
 */
export function canHostAgents(runtime: ModelRuntime | undefined): boolean {
  return usesLlamaServer(runtime) || runtime === "remote";
}

// ---------------------------------------------------------------------------
// Matching files on disk
// ---------------------------------------------------------------------------

/**
 * Whether a file on disk is this model file. Case-insensitive; also accepts
 * node-llama-cpp's download names, which prefix `hf_<owner>_[<repo>_]`.
 */
export function matchesModelFile(fileName: string, file: ModelFile): boolean {
  const name = fileName.toLowerCase();
  return [file.name, ...(file.aliases ?? [])].some((candidate) => {
    const target = candidate.toLowerCase();
    return (
      name === target || (name.startsWith("hf_") && name.endsWith(`_${target}`))
    );
  });
}

/**
 * The quantization to use on this GPU: the best one whose `minVRAM` it
 * meets, else the smallest. Unknown hardware gets the best.
 */
export function pickModelFile<T extends ModelFile>(
  files: T[],
  vramGB: number | null
): T | undefined {
  if (files.length === 0) return undefined;
  if (vramGB === null) return files[0];
  return files.find((file) => vramGB >= file.minVRAM) ?? files.at(-1);
}

// ---------------------------------------------------------------------------
// Fit and recommendations
// ---------------------------------------------------------------------------

/**
 * How well a variant suits this machine:
 * - "good": at or above the recommended VRAM
 * - "tight": runs, but slower or with less context
 * - "too-large": below the minimum VRAM or RAM
 * - "unknown": the hardware could not be read
 */
export type ModelFit = "good" | "tight" | "too-large" | "unknown";

export function getModelFit(
  model: Pick<ModelMetadata, "hardware">,
  hardware: HardwareInfo | null
): ModelFit {
  if (hardware?.vramGB == null) return "unknown";
  const { vramGB, ramGB } = hardware;
  const { minVRAM, recommendedVRAM, minRAM } = model.hardware;
  if (vramGB < minVRAM || (ramGB !== null && ramGB < minRAM)) {
    return "too-large";
  }
  return vramGB >= recommendedVRAM ? "good" : "tight";
}

/**
 * The variant to suggest from a family: the first that runs well here, else
 * the first that runs at all. Undefined when hardware is unknown or nothing
 * fits.
 */
export function getRecommendedVariant(
  family: Pick<ModelFamilyEntry, "variants">,
  hardware: HardwareInfo | null
): ModelMetadata | undefined {
  const fits = family.variants.map((variant) => ({
    variant,
    fit: getModelFit(variant, hardware),
  }));
  return (
    fits.find((entry) => entry.fit === "good")?.variant ??
    fits.find((entry) => entry.fit === "tight")?.variant
  );
}
