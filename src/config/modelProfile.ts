/**
 * How a library model runs, resolved in one place
 *
 * Everything a model load or request needs from the catalog comes from
 * here, so a new setting is one field in profiles/models.json plus one line
 * in this resolver, and every caller gets it (docs/MODEL_PROFILES.md).
 * Order, first that sets it wins: the file entry, then the variant. The
 * GGUF's own values (general.sampling) and SHIELD's defaults apply where
 * neither does, in the code that reads them.
 */

import type { ModelFile, ModelMetadata, ServerPlacement } from "./models";
import type { ModelFamily } from "../types/prompts";

/** What a llama-server load takes from the catalog */
export interface ServerProfile {
  /** The window loaded unless the user picked one */
  contextSize: number;
  placement?: ServerPlacement;
  reasoningEffort?: string;
  reasoningBudget?: number;
  presencePenalty?: number;
}

type ProfileSource = Pick<
  ModelMetadata,
  | "contextSize"
  | "serverPlacement"
  | "reasoningEffort"
  | "reasoningBudget"
  | "presencePenalty"
>;

/** The settings a load of this file of this variant uses */
export function resolveServerProfile(
  model: ProfileSource,
  file: Pick<
    ModelFile,
    "contextSize" | "serverPlacement" | "reasoningEffort" | "reasoningBudget"
  >
): ServerProfile {
  return {
    contextSize: file.contextSize ?? model.contextSize,
    placement: file.serverPlacement ?? model.serverPlacement,
    reasoningEffort: file.reasoningEffort ?? model.reasoningEffort,
    reasoningBudget: file.reasoningBudget ?? model.reasoningBudget,
    presencePenalty: model.presencePenalty,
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
