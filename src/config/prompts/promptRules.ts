/** Working rules added to the tool prompts, each with the run that called for it */

/**
 * How a Code session's answer reads after the work. Answers had become a
 * transcript: every command with its cd and 2>&1, exit codes, test counts
 * per file and full paths, each in backticks. The user found Team and Code
 * answers messy and unappealing (2026-11-16). The facts stay; the noise
 * goes, unless something failed or the user asks.
 */
export const ANSWER_STYLE =
  'When you answer, give the outcome, not a transcript: start with one line on what is done, then a few short points, one per change, naming files by name (not full path). Give the test result in one line, like "All 22 tests pass". Leave out the commands you ran, exit codes and per-file counts unless something failed or the user asks for them.';

/**
 * With a terminal (run_command, Code sessions). Models wrote scripts they
 * never ran - Qwen's lint-scripts.ps1 crashed on the one path that mattered
 * (2026-09-26) - and reported fixes as working without testing them. Given
 * the terminal, Qwen3-Coder ran a test whose output said "✗ Failed to load
 * set-radio.ps1" and answered "All Tests Passed Successfully" (2026-09-28).
 * The fourth sentence follows Codex's prompt: mention failures you did not
 * fix. The last: checking a spending tracker, Bonsai 2 added test entries
 * to the user's own data file, then deleted an entry that was there before
 * while removing them (g5 step 17); in the next run it seeded a temporary
 * file every time, so it knows how (2026-11-09).
 */
/** The terminal's name: bash for a hosted model (config/bashTool.ts) */
export function terminalName(tools: { name: string }[]): string | null {
  return tools.some((t) => t.name === "bash")
    ? "bash"
    : tools.some((t) => t.name === "run_command")
      ? "run_command"
      : null;
}

export const checkYourWork = (terminal: string) =>
  CHECK_YOUR_WORK.replace("with run_command", `with ${terminal}`);

const CHECK_YOUR_WORK =
  "After changing code, run its tests or the script with run_command when the project has a way to, and fix what fails before you answer. Read the whole output, not just the exit code: a line that says something failed means it failed. Report what the command actually showed, and name every failure you did not fix; never say something passes or works without having run it. Test with throwaway data, such as a temporary file or folder, never the user's own data files. " +
  ANSWER_STYLE;

/**
 * With update_plan (Code sessions). The user found themselves asking cloud
 * models for a live plan document, and to keep it updated; the plan tool
 * does that without a file, and SHIELD sends the plan back to the model
 * (src/config/plan.ts). Codex's prompt asks the same: a plan for
 * non-trivial work, one step in progress, none for simple requests.
 */
export const PLAN_RULE =
  "For a task with several steps (building a feature, fixing several problems), first call update_plan with 3-7 short steps, then keep it current as you work: one step in_progress at a time, each marked completed once it is done and checked. When the user has changed the plan, follow their version. Skip the plan for questions and one-step changes.";

/**
 * With a project folder. Asked "What's in this project?", Qwen3-Coder only
 * listed the folder and guessed ("cart.js - likely containing cart-related
 * functionality") without reading a file (2026-09-28).
 */
export const READ_BEFORE_DESCRIBING =
  "Never describe what a file contains without reading it. Asked what is in this folder or project, read its README and main files before answering, and say what they actually do.";

/**
 * For a long request on a cloud model, which SHIELD does not nudge after
 * each step (handlers/runRules.ts). The user can still steer or stop it.
 */
export const SEE_IT_THROUGH =
  "For a request with several parts, keep working until every part is done and checked: a failed command or test is a step to fix, not a reason to stop. End your turn only when the whole request is done, or when you need the user to decide something.";
