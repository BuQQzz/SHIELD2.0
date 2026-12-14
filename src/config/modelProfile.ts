/**
 * How a library model runs, resolved in one place
 *
 * Everything a model load or request needs from the catalog comes from
 * here, so a new setting is one field in profiles/models.json plus one line
 * in this resolver, and every caller gets it (docs/MODEL_PROFILES.md).
 * Most specific wins: the file's tier for this GPU, the file, the variant's
 * tier, the variant. The GGUF's own values (general.sampling) and SHIELD's
 * defaults apply where none of them does, in the code that reads them.
 */

import type {
  ModelFile,
  ModelMetadata,
  ModelTier,
  ServerPlacement,
  SpeculativeDecoding,
} from "./models";
import type { ModelFamily } from "../types/prompts";

/** What a llama-server load takes from the catalog */
export interface ServerProfile {
  /** The window loaded unless the user picked one */
  contextSize: number;
  placement?: ServerPlacement;
  reasoningEffort?: string;
  reasoningBudget?: number;
  presencePenalty?: number;
  /** Unset: SHIELD's default, ngram-mod */
  speculative?: SpeculativeDecoding;
  /** `--min-p`, the server's default for requests */
  minP?: number;
}

type VariantSource = Pick<
  ModelMetadata,
  | "contextSize"
  | "serverPlacement"
  | "reasoningEffort"
  | "reasoningBudget"
  | "presencePenalty"
  | "speculative"
  | "tiers"
  | "sampling"
>;

type FileSource = Pick<
  ModelFile,
  | "contextSize"
  | "serverPlacement"
  | "reasoningEffort"
  | "reasoningBudget"
  | "speculative"
  | "tiers"
>;

/**
 * The tier for this GPU: the highest `minVramGB` it meets. None when the
 * GPU is unknown, so an unknown machine gets the base settings
 */
export function pickTier(
  tiers: ModelTier[] | undefined,
  vramGB: number | null | undefined
): ModelTier | undefined {
  if (!tiers || vramGB == null) return undefined;
  return tiers
    .filter((tier) => vramGB >= tier.minVramGB)
    .sort((a, b) => b.minVramGB - a.minVramGB)[0];
}

/**
 * The settings a load of this file of this variant uses on a GPU with
 * `vramGB` of memory (as sold; null or unset when unknown)
 */
export function resolveServerProfile(
  model: VariantSource,
  file: FileSource,
  { vramGB }: { vramGB?: number | null } = {}
): ServerProfile {
  const variantTier = pickTier(model.tiers, vramGB);
  const fileTier = pickTier(file.tiers, vramGB);
  return {
    contextSize:
      fileTier?.contextSize ??
      file.contextSize ??
      variantTier?.contextSize ??
      model.contextSize,
    placement:
      fileTier?.serverPlacement ??
      file.serverPlacement ??
      variantTier?.serverPlacement ??
      model.serverPlacement,
    reasoningEffort: file.reasoningEffort ?? model.reasoningEffort,
    reasoningBudget: file.reasoningBudget ?? model.reasoningBudget,
    presencePenalty: model.presencePenalty,
    speculative:
      fileTier?.speculative ??
      file.speculative ??
      variantTier?.speculative ??
      model.speculative,
    minP: model.sampling?.minP,
  };
}

const PROMPT_FAMILIES: readonly ModelFamily[] = [
  "llama",
  "qwen",
  "mistral",
  "phi",
  "gemma",
  "deepseek",
  "generic",
];

/**
 * The prompt family a catalog entry names in chatTemplate, or undefined
 * when it names none SHIELD has a prompt for ("auto": the GGUF's own
 * template, prompted as generic)
 */
export function promptFamilyOf(
  model: Pick<ModelMetadata, "chatTemplate">
): ModelFamily | undefined {
  return PROMPT_FAMILIES.find((family) => family === model.chatTemplate);
}
