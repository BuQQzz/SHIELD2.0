import {
  getModelFit,
  pickModelFile,
  type HardwareInfo,
  type ModelFile,
  type ModelMetadata,
} from "./models.js";

export interface BetterFile {
  file: ModelFile;
  /** It drafts with a head of its own (MTP), and the installed files do not */
  faster: boolean;
}

/**
 * The file picked for this GPU, when the model is installed without it: a
 * model counts as installed with any of its files, so nothing else would
 * tell the user. None when the GPU is unknown or too small for the model.
 */
export function findBetterFile(
  model: ModelMetadata,
  installedFiles: readonly string[],
  hardware: HardwareInfo | null
): BetterFile | undefined {
  if (installedFiles.length === 0 || hardware?.vramGB == null) return undefined;
  if (getModelFit(model, hardware) === "too-large") return undefined;

  const file = pickModelFile(model.files, hardware.vramGB);
  if (!file || installedFiles.includes(file.name)) return undefined;

  const hasHead = (f: ModelFile) =>
    f.speculative?.type === "draft-mtp" ||
    !!f.tiers?.some((tier) => tier.speculative?.type === "draft-mtp");
  const installed = model.files.filter((f) => installedFiles.includes(f.name));
  return { file, faster: hasHead(file) && !installed.some(hasHead) };
}
