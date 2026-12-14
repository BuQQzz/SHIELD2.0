/** A command's output as the model gets it: cleaned, cut to fit, failures first */

/**
 * Output kept for the model: the start, and more of the end, where errors
 * and test summaries are. 8,000 characters fits the smallest result budget
 * (a third of an 8k window, messageHandler.ts).
 */
export const OUTPUT_HEAD_CHARS = 2000;

export const OUTPUT_TAIL_CHARS = 6000;

// eslint-disable-next-line no-control-regex -- colour codes start with ESC
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

/** Colour codes out; a line redrawn with \r (progress bars) keeps its last state */
function cleanOutput(text: string): string {
  return text
    .replace(ANSI, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n");
}

/** Keeps the first and last characters of a stream of output */
export class OutputCollector {
  private head = "";
  private tail = "";
  private dropped = 0;

  constructor(
    private readonly headMax = OUTPUT_HEAD_CHARS,
    private readonly tailMax = OUTPUT_TAIL_CHARS
  ) {}

  push(text: string): void {
    if (this.head.length < this.headMax) {
      const room = this.headMax - this.head.length;
      this.head += text.slice(0, room);
      text = text.slice(room);
    }
    if (!text) return;
    this.tail += text;
    if (this.tail.length > this.tailMax) {
      this.dropped += this.tail.length - this.tailMax;
      this.tail = this.tail.slice(-this.tailMax);
    }
  }

  toString(): string {
    const cut =
      this.dropped > 0
        ? `\n[... ${this.dropped.toLocaleString("en-US")} characters cut ...]\n`
        : "";
    return (cleanOutput(this.head) + cut + cleanOutput(this.tail)).trimEnd();
  }
}

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Lines that report something going wrong: a test's cross, a FAIL or ERROR
 * line, "3 failed", an exception or an "error:", PowerShell's "cannot be
 * found" and "is not recognized". Deliberately loose - one wrong flag costs
 * a sentence; a missed failure costs a false "all tests passed".
 */
const FAILURE_PATTERNS = [
  /^\s*(✗|✘|❌|×|✖)/,
  /^\s*(FAIL|FAILED|ERROR|ERR!?|FATAL)\b/,
  /\b[1-9]\d* (failed|failing|failures?|errors?)\b/i,
  /\b\w*(error|exception):/i,
  /\berror [A-Z]{1,4}\d{2,5}\b/,
  /^\s*Traceback \(most recent call last\)/,
  /\b(cannot|could not|can't) (be )?(find|found|load|open|access|resolve)\b/i,
  /\bis not recognized as\b/i,
  /\bnpm ERR!/,
];

/** A line that says it passed, even if it names an error ("✓ handles errors") */
const PASS_LINE = /^\s*(✓|✔|√|PASS\b|ok\b)/i;

/**
 * Source code, not something that went wrong: a printed `except
 * ValueError:` matched "error:". Bonsai 2 read spend.py with sed and was
 * told three times in one step that its handlers looked like failures
 * ("false positives from the heuristic", g30 step 17, 2026-11-11). A
 * grep -n or awk line number in front is allowed.
 */
const CODE_LINE =
  /^(\d+[:|\t-]\s*)?['"]?\s*(except\b|}?\s*catch\b|raise\b|throw\b|rescue\b|class\s+\w+|def\s|(async\s+)?function\b|from\s+\S+\s+import\b|import\b|if\b|elif\b|return\b|print\(|console\.\w+\(|logger?\.\w+\(|#|\/\/)/;

export const MAX_FAILURE_LINES = 8;

/** Lines of the output that look like failures, first ones first */
export function failureLines(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !PASS_LINE.test(line) &&
        !CODE_LINE.test(line) &&
        FAILURE_PATTERNS.some((pattern) => pattern.test(line))
    );
}

/**
 * "Exit code 1 · 2.4 s", then the output. An exit code of 0 says nothing
 * about output like "✗ Failed to load set-radio.ps1": a test script that
 * catches its own errors still exits 0, and Qwen3-Coder read exactly that
 * run as "All Tests Passed Successfully" (2026-09-28). So those lines are
 * listed after the output, where the model cannot miss them.
 */
export function formatRun(
  exitCode: number | null,
  elapsedMs: number,
  output: string
): string {
  const run = `Exit code ${exitCode ?? "unknown"} · ${seconds(elapsedMs)}\n${output || "(no output)"}`;
  const failures = exitCode === 0 ? failureLines(output) : [];
  if (failures.length === 0) return run;
  const shown = failures
    .slice(0, MAX_FAILURE_LINES)
    .map(
      (line) => `- ${line.length > 160 ? `${line.slice(0, 157)}...` : line}`
    );
  const more =
    failures.length > MAX_FAILURE_LINES
      ? `\n- and ${failures.length - MAX_FAILURE_LINES} more`
      : "";
  const count = `${failures.length} line${failures.length === 1 ? "" : "s"}`;
  return `${run}\n\n[Exit code 0, but ${count} of the output look${failures.length === 1 ? "s" : ""} like failures. Fix them, or tell the user about each one in your answer - do not report success over them:\n${shown.join("\n")}${more}]`;
}
