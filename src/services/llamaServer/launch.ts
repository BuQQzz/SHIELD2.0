/**
 * How SHIELD starts llama-server (main process only)
 *
 * The launch profile comes from docs/archive/RUNTIME_SPEED_RESEARCH.md: on a 12 GB
 * GPU it runs Qwen3-Coder-30B at 32k context 3.7-8x faster than
 * node-llama-cpp's whole-layer split.
 */

import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import type {
  ServerPlacement,
  SpeculativeDecoding,
} from "../../config/models.js";

const helpTexts = new Map<string, Promise<string | null>>();

/**
 * A llama-server build's `--help` text, read once per binary, for options
 * that only some builds have (draft-mtp). Null when it cannot be read: the
 * load then uses only what every supported build has
 */
export function readServerHelp(binary: string): Promise<string | null> {
  let text = helpTexts.get(binary);
  if (!text) {
    text = new Promise((resolve) => {
      execFile(
        binary,
        ["--help"],
        {
          timeout: 30_000,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
          cwd: path.dirname(binary),
        },
        (error, stdout, stderr) => {
          const out = `${stdout ?? ""}\n${stderr ?? ""}`;
          resolve(out.includes("--spec-type") ? out : error ? null : out);
        }
      );
    });
    helpTexts.set(binary, text);
  }
  return text;
}

export interface LaunchOptions {
  modelPath: string;
  contextSize: number;
  port: number;
  /** CPU threads for the parts that run in system RAM */
  threads: number;
  /**
   * Tokens a thinking model may spend thinking per reply. Off unless set,
   * on purpose: llama-server cuts the thought off at the budget and the
   * model carries on thinking in the visible answer (2026-10-20: a long
   * reasoning list continued in the content, and an orchestrator's chat
   * filled with its own deliberation ending in a literal </think>). A
   * thinking model that spends a whole reply thinking now gets an
   * explanation instead (src/utils/emptyReply.ts).
   */
  reasoningBudget?: number;
  /**
   * Speculative decoding (SpeculativeDecoding): ngram-mod when unset. The
   * caller has already checked the runtime supports it (resolveSpeculative)
   */
  speculative?: SpeculativeDecoding;
  /** A fixed placement instead of `--fit` (ServerPlacement) */
  placement?: ServerPlacement;
  /** `--min-p`, the default for requests; llama.cpp's own (0.05) when unset */
  minP?: number;
}

/** The server arguments for a speculative decoding setting */
export function speculativeArgs(
  speculative: SpeculativeDecoding | undefined
): string[] {
  switch (speculative?.type ?? "ngram-mod") {
    case "none":
      return [];
    case "draft-mtp": {
      const mtp = speculative as Extract<
        SpeculativeDecoding,
        { type: "draft-mtp" }
      >;
      return [
        "--spec-type",
        mtp.alsoFromText ? "draft-mtp,ngram-mod" : "draft-mtp",
        "--spec-draft-n-min",
        String(mtp.draftMin ?? 0),
        "--spec-draft-n-max",
        String(mtp.draftMax ?? 3),
        "--spec-draft-p-min",
        String(mtp.pMin ?? 0),
        ...(mtp.draftCacheType
          ? [
              "--spec-draft-type-k",
              mtp.draftCacheType,
              "--spec-draft-type-v",
              mtp.draftCacheType,
            ]
          : []),
      ];
    }
    default:
      return ["--spec-type", "ngram-mod"];
  }
}

/**
 * The speculative decoding a load gets on this runtime:
 * - SHIELD_SPEC_TYPE=none turns it off for every model (a hang test,
 *   2026-10-21)
 * - draft-mtp only on a build whose `--help` lists it; otherwise ngram-mod,
 *   with the reason, so an older runtime still loads the model
 */
export function resolveSpeculative(
  wanted: SpeculativeDecoding | undefined,
  helpText: string | null,
  env: NodeJS.ProcessEnv = process.env
): { speculative: SpeculativeDecoding; note?: string } {
  if (env.SHIELD_SPEC_TYPE === "none") return { speculative: { type: "none" } };
  const speculative = wanted ?? { type: "ngram-mod" };
  if (speculative.type === "draft-mtp" && !helpText?.includes("draft-mtp")) {
    return {
      speculative: { type: "ngram-mod" },
      note: "This llama-server build has no draft-mtp; using ngram-mod. A newer runtime (Settings > Runtime) drafts with the model's MTP head.",
    };
  }
  return { speculative };
}

/**
 * - `--fit on`: llama.cpp places tensors to fit the VRAM that is free at
 *   launch, keeping a margin. For MoE models it moves experts, not whole
 *   layers, to system RAM. A fixed placement is risky: when VRAM runs out
 *   the Windows driver silently spills into shared memory and speed
 *   collapses up to 30x instead of failing.
 * - `-ub/-b 2048`: big batches amortise copying RAM-resident experts to the
 *   GPU, 2.8x faster prompt reading.
 * - `--spec-type ngram-mod`: drafts from text already in the context, +65%
 *   on edits (output that repeats a file) at no cost elsewhere. A profile
 *   may ask for draft-mtp or none instead (SpeculativeDecoding).
 * - `-np 1`: one slot, so each turn reuses the previous turn's cache.
 * - `--load-mode none`: read weights into RAM rather than memory-mapping
 *   them, as llama.cpp recommends with experts in RAM. mmap halves the
 *   commit but reads prompts 30-54% slower, decodes up to 38% slower and
 *   keeps the whole file resident (RUNTIME_SPEED_RESEARCH Finding 6).
 * - `--jinja`: format chats with the model's own template.
 */
export function buildServerArgs(options: LaunchOptions): string[] {
  return [
    "--model",
    options.modelPath,
    "--host",
    "127.0.0.1",
    "--port",
    String(options.port),
    "--ctx-size",
    String(options.contextSize),
    "--parallel",
    "1",
    ...(options.placement?.allLayersOnGpu
      ? ["--fit", "off", "--n-gpu-layers", "all"]
      : ["--fit", "on"]),
    ...(options.placement?.kvCacheType
      ? [
          "--cache-type-k",
          options.placement.kvCacheType,
          "--cache-type-v",
          options.placement.kvCacheType,
        ]
      : []),
    "--flash-attn",
    "on",
    "--ubatch-size",
    String(options.placement?.ubatchSize ?? 2048),
    "--batch-size",
    "2048",
    "--threads",
    String(options.threads),
    ...speculativeArgs(options.speculative),
    ...(options.minP === undefined ? [] : ["--min-p", String(options.minP)]),
    "--load-mode",
    "none",
    "--jinja",
    ...(options.reasoningBudget === undefined
      ? []
      : [
          "--reasoning-budget",
          String(options.reasoningBudget),
          "--reasoning-budget-message",
          REASONING_BUDGET_MESSAGE,
        ]),
    "--no-webui",
  ];
}

/**
 * Least tokens between the points a server can resume reading from. Models
 * with recurrent layers (Bonsai 2 and 2.5) go back only to a saved point, and
 * the default of 8,192 left a reopened chat, read in one go, with almost none:
 * the first clearing read 10,564 tokens again, 27 s, against 5,031, 14 s, with
 * 1,024 (Bonsai 2.5 MTP, 2026-12-30). Each point takes ~150 MB of RAM; the
 * server's cap of 32 points stays.
 */
const CHECKPOINT_SPACING = "1024";

/**
 * The server's environment: SHIELD's, with closer resume points (as a
 * variable, which a build without the setting ignores; a flag would stop it
 * from starting) and CUDA graphs off if the placement says so
 */
export function serverEnv(
  placement: ServerPlacement | undefined,
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  return {
    LLAMA_ARG_CHECKPOINT_MIN_SPACING_NT: CHECKPOINT_SPACING,
    ...env,
    ...(placement?.cudaGraphs === false
      ? { GGML_CUDA_DISABLE_GRAPHS: "1" }
      : {}),
  };
}

/**
 * Written into the thought when its budget runs out, so the model goes on
 * to act rather than stopping mid-sentence
 */
const REASONING_BUDGET_MESSAGE =
  "\n\nThinking budget reached. Act now on what I have worked out.\n";

/**
 * Threads for CPU-side work. Decode is bound by memory bandwidth, so past
 * about 8 threads more only adds contention (8: 40.0 tok/s, 16: 37.6 on a
 * 12-core Ryzen). Half the logical CPUs, at most 8.
 */
export function defaultThreads(logicalCpus = os.cpus().length): number {
  return Math.max(1, Math.min(8, Math.floor(logicalCpus / 2)));
}

/** SHIELD's own installed build (Settings › Runtime), set by the main process */
let managedServer: () => string | undefined = () => undefined;

export function setManagedServerLookup(lookup: () => string | undefined) {
  managedServer = lookup;
}

/**
 * Where llama-server comes from: `SHIELD_LLAMA_SERVER`, else the build
 * SHIELD installed and checked (Settings › Runtime). With neither, none:
 * the app asks for the runtime to be installed. It used to fall back to the
 * Bonsai demo's own build, older than the one SHIELD is tested with; an
 * old build forced through SHIELD_LLAMA_SERVER aborted on the first message
 * on an RTX 2070 SUPER ("flash_attn_ext_f16 has no device code compatible
 * with CUDA arch 750", 2026-11-14), so an untested build is never picked
 * up on its own.
 */
export function locateLlamaServer(
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = fs.existsSync,
  managed: string | undefined = managedServer()
): { binary: string; source: "env" | "managed" } | undefined {
  const candidates = [
    { binary: env.SHIELD_LLAMA_SERVER, source: "env" as const },
    { binary: managed, source: "managed" as const },
  ];
  const found = candidates.find((c) => !!c.binary && exists(c.binary));
  return found ? { binary: found.binary!, source: found.source } : undefined;
}

/** The llama-server a model load starts; undefined when none exists */
export function findLlamaServer(
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = fs.existsSync,
  managed: string | undefined = managedServer()
): string | undefined {
  return locateLlamaServer(env, exists, managed)?.binary;
}
