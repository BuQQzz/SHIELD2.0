/** The user's requests and the model's tool calls, as the capsule lists them */

import { extractToolCalls } from "../../handlers/toolCallParsing.js";
import { isToolResultTurn } from "../contextBreakdown.js";
import type { HistoryEntry } from "../historyCompaction.js";
import { trashName } from "../../utils/platform.js";
import { UPDATE_PLAN_TOOL_NAME, type PlanStep } from "../../config/plan.js";
import type { CapsuleStep } from "./types.js";

/**
 * The latest request, kept nearly whole: it is the task under way. Cut to
 * 300 characters, a 700-character request lost its file name, its grouping
 * and its last step to a summary mid-task, and Bonsai 2 27B finished
 * without them (2026-10-29).
 */
const MAX_LATEST_REQUEST_CHARS = 2000;

const VERBS: Record<string, string> = {
  read_file: "read",
  read_text_file: "read",
  read_media_file: "read",
  read_multiple_files: "read",
  write_file: "wrote",
  edit_file: "edited",
  append_file: "added to",
  create_directory: "created folder",
  list_directory: "listed",
  list_directory_with_sizes: "listed",
  directory_tree: "mapped",
  move_file: "moved",
  search_files: "searched",
  get_file_info: "checked",
  delete_file: `moved to the ${trashName()}`,
  list_allowed_directories: "listed the allowed folders",
  web_search: "searched the web for",
  fetch_page: "read the page",
  run_command: "ran",
  search_memory: "searched memory for",
  open_memory: "opened memory",
  update_plan: "updated the plan",
};

/**
 * What the user typed, without what SHIELD adds for the model: the
 * [Current folder], [Not run] and work-record notes, and the tool-retry
 * wrapper.
 */
export function requestText(
  content: string,
  maxChars = MAX_LATEST_REQUEST_CHARS
): string {
  let text = content.replace(
    /\s*\[(?:Current folder: |Not run: |SHIELD's record of |From SHIELD's memory |SHIELD: )[\s\S]*?\]\s*$/,
    ""
  );
  if (text.startsWith("You have MCP filesystem tools available")) {
    text = text.match(/\nUser request: ([\s\S]*)$/)?.[1] ?? text;
  }
  text = text.replace(/\s+/g, " ").trim();
  return shorten(text, maxChars);
}

export function shorten(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** What a call acted on, as the model wrote it */
function stepTarget(args: Record<string, unknown>): string {
  const text = (value: unknown) =>
    typeof value === "string" && value ? value : undefined;
  const source = text(args.source);
  const destination = text(args.destination);
  if (source && destination) return `${source} → ${destination}`;
  const paths = Array.isArray(args.paths)
    ? args.paths.filter((p): p is string => typeof p === "string")
    : [];
  return (
    text(args.path) ??
    (paths.length > 0 ? paths.join(", ") : undefined) ??
    (text(args.query) ? `"${args.query}"` : undefined) ??
    text(args.url) ??
    (text(args.command) ? `\`${args.command}\`` : undefined) ??
    ""
  );
}

/**
 * How each call in a reply turned out, from the tool-result turn after it:
 * one <tool_result> per call, in order. Unknown when the counts differ (a
 * repeated call is answered without an envelope).
 */
function outcomes(
  callCount: number,
  resultTurn: HistoryEntry | undefined
): (CapsuleStep["outcome"] | undefined)[] {
  if (!resultTurn || !isToolResultTurn(resultTurn.content)) return [];
  const blocks = resultTurn.content.split("<tool_result").slice(1);
  if (blocks.length !== callCount) return [];
  return blocks.map((block) => {
    if (!block.includes("<error>")) return undefined;
    return /NOT executed/.test(block) ? "not run" : "failed";
  });
}

/** The tool calls in `entries`, merged into steps with counts */
export function stepsFrom(entries: HistoryEntry[]): CapsuleStep[] {
  const steps: CapsuleStep[] = [];
  entries.forEach((entry, i) => {
    if (entry.role !== "assistant") return;
    const calls = extractToolCalls(entry.content);
    const results = outcomes(calls.length, entries[i + 1]);
    calls.forEach((call, j) => {
      addStep(steps, {
        verb: VERBS[call.tool] ?? `used ${call.tool}`,
        target: stepTarget(call.arguments),
        count: 1,
        outcome: call.argumentsError ? "not run" : results[j],
      });
    });
  });
  return steps;
}

/** Counts a repeat of the same step instead of listing it twice */
export function addStep(steps: CapsuleStep[], step: CapsuleStep): void {
  const same = steps.find(
    (s) =>
      s.verb === step.verb &&
      s.target === step.target &&
      s.outcome === step.outcome
  );
  if (same) same.count += step.count;
  else steps.push({ ...step });
}

/** The steps of the last update_plan call in `entries`, if any */
export function planFrom(entries: HistoryEntry[]): PlanStep[] | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.role !== "assistant") continue;
    const calls = extractToolCalls(entry.content).filter(
      (call) => call.tool === UPDATE_PLAN_TOOL_NAME && !call.argumentsError
    );
    const steps = (calls.at(-1)?.arguments as { plan?: unknown } | undefined)
      ?.plan;
    if (!Array.isArray(steps)) continue;
    const plan = steps
      .filter(
        (s): s is PlanStep =>
          typeof s === "object" &&
          s !== null &&
          typeof (s as PlanStep).step === "string"
      )
      .map((s) => ({ step: s.step, status: s.status }));
    if (plan.length > 0) return plan;
  }
  return undefined;
}
