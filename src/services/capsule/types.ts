/** What a task capsule holds */

import type { PlanStep } from "../../config/plan.js";

export interface CapsuleStep {
  /** "wrote", "read", "searched the web for" */
  verb: string;
  /** Path, URL or query as the model gave it */
  target: string;
  count: number;
  /** Set when the call did not do what the verb says */
  outcome?: "failed" | "not run";
}

export interface Capsule {
  /** What the user typed, oldest first, trimmed */
  requests: string[];
  /** Requests older than the list keeps */
  earlierRequests: number;
  steps: CapsuleStep[];
  /** Steps older than the list keeps */
  earlierSteps: number;
  /** The model's note: where the work stands, decisions, what is left */
  note: string;
  /**
   * The model's plan as its last removed update_plan call left it. Kept by
   * SHIELD, as the lists are: DeepSeek V4.1 Flash, asked for a checklist
   * line in its note on a 14-part task, folded it into its State line, and
   * its update_plan calls had gone into the summary (2026-11-23)
   */
  plan?: PlanStep[];
}
