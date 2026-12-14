/** The script files a command runs */

/** Commands that read, search, list or copy a script file without running it */
const SCRIPT_READERS = new Set([
  "cat",
  "head",
  "tail",
  "grep",
  "egrep",
  "rg",
  "sed",
  "awk",
  "wc",
  "less",
  "more",
  "diff",
  "ls",
  "stat",
  "file",
  "git",
  "cp",
  "mv",
  "nl",
  "sort",
  "get-content",
  "gc",
  "type",
  "select-string",
  "sls",
  "get-item",
  "test-path",
  "findstr",
]);

const SCRIPT_FILE = /\.(ps1|psm1|bat|cmd|py|js|mjs|cjs|ts|sh|rb|pl)$/i;

/**
 * Script files a command names, as written ("test-scripts.ps1",
 * ".\run.ps1"). The permission bar shows the ones the model wrote itself:
 * approving `powershell -File integration-test.ps1` approved a script
 * Qwen3-Coder had written seconds before, which ran set-radio.ps1 - a
 * script that switches the Wi-Fi radio (2026-09-28).
 */
export function scriptsInCommand(command: string): string[] {
  // A command that only reads or searches the script runs nothing: g5's
  // `grep -n date spend.py` and `sed -n '431,560p' spend.py` were shown as
  // "Runs spend.py" (2026-11-09)
  const running = command
    .split(/&&|\|\||[;|\n]/)
    .filter((part) => {
      const first =
        part
          .trim()
          .split(/\s+/)[0]
          ?.replace(/^["'&(]+/, "") ?? "";
      return !SCRIPT_READERS.has(first.toLowerCase());
    })
    .join(" ");
  const words = running
    .split(/\s+/)
    .map((word) => word.replace(/^["'&(]+/, "").replace(/["');|]+$/, ""))
    .filter(
      (word) =>
        !word.startsWith("-") && !/[*?]/.test(word) && SCRIPT_FILE.test(word)
    );
  return [...new Set(words)];
}
