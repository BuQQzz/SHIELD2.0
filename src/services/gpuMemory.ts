/**
 * What only a GPU session can tell: how much memory the GPU has, and what a
 * model's context would take on it (main process only)
 *
 * node-llama-cpp opens a CUDA session for both, which holds about 100 MB of
 * GPU memory until its process ends, even after dispose(). In SHIELD's own
 * process that was lost to every model for as long as the app ran: Bonsai 2.5
 * with its draft head missed fitting an 8 GB GPU by 73 MB (2026-12-29). So a
 * helper process asks, answers and exits. Without a GPU session the library
 * reports sizes of zero, so sizing cannot simply be done in this process.
 */

import { execFile } from "child_process";

const HELPER_TIMEOUT_MS = 60_000;

/** Marks the answer among whatever the library prints */
const ANSWER = "SHIELD_GPU ";

const HELPER = `
const [library, request] = process.argv.slice(1);
const { modelPath, contextSizes } = JSON.parse(request);
import(library).then(async ({ getLlama, GgufInsights, readGgufFileInfo }) => {
  const llama = await getLlama();
  const answer = {
    total: llama.gpu === false ? null : (await llama.getVramState()).total,
  };
  if (modelPath) {
    const file = await readGgufFileInfo(modelPath);
    try {
      const insights = await GgufInsights.from(file, llama);
      answer.model = {
        trainContextSize: insights.trainContextSize ?? null,
        totalLayers: insights.totalLayers,
        modelSize: insights.modelSize,
        sizes: await Promise.all(
          contextSizes
            .filter((size) => size <= (insights.trainContextSize ?? Infinity))
            .map(async (contextSize) => ({
              contextSize,
              gpuVram: (
                await insights.estimateContextResourceRequirementsV2({
                  contextSize,
                  modelGpuLayers: insights.totalLayers,
                  flashAttention: true,
                })
              ).gpuVram,
            }))
        ),
      };
    } catch (error) {
      answer.unsized = String(error?.message ?? error);
    }
  }
  process.stdout.write("\\n${ANSWER}" + JSON.stringify(answer) + "\\n", () =>
    process.exit(0)
  );
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
`;

export interface ModelSizes {
  /** Null when the model does not state it */
  trainContextSize: number | null;
  totalLayers: number;
  modelSize: number;
  /** GPU memory per context size, up to the trained context */
  sizes: { contextSize: number; gpuVram: number }[];
}

interface HelperAnswer {
  /** Bytes; null when no GPU backend is available */
  total: number | null;
  model?: ModelSizes;
  /** Why the library cannot size this model */
  unsized?: string;
}

/** The helper's answer, from what it printed. Throws when it gave none. */
export function parseHelperAnswer(stdout: string): HelperAnswer {
  const line = stdout.split("\n").find((l) => l.startsWith(ANSWER));
  if (!line) throw new Error("The GPU helper gave no answer");
  const answer = JSON.parse(line.slice(ANSWER.length)) as HelperAnswer;
  if (
    answer.total !== null &&
    !(typeof answer.total === "number" && answer.total > 0)
  ) {
    throw new Error(`The GPU helper answered ${String(answer.total)}`);
  }
  return answer;
}

function askHelper(request: {
  modelPath?: string;
  contextSizes?: number[];
}): Promise<HelperAnswer> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [
        "-e",
        HELPER,
        import.meta.resolve("node-llama-cpp"),
        JSON.stringify(request),
      ],
      {
        // Electron's own binary, run as plain Node
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: HELPER_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        try {
          resolve(parseHelperAnswer(stdout));
        } catch (reason) {
          reject(
            new Error(
              `${reason instanceof Error ? reason.message : String(reason)}: ${
                stderr.trim().slice(-400) || error?.message || "no output"
              }`
            )
          );
        }
      }
    );
  });
}

/** Total GPU memory in bytes, or null when no GPU backend is available */
export async function readGpuMemory(): Promise<number | null> {
  return (await askHelper({})).total;
}

/** What each context size takes on the GPU. Throws for an unknown format. */
export async function sizeModel(
  modelPath: string,
  contextSizes: number[]
): Promise<ModelSizes> {
  const { model, unsized } = await askHelper({ modelPath, contextSizes });
  if (!model) throw new Error(unsized ?? "The GPU helper did not size it");
  return model;
}
