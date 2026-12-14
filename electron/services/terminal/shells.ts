/** The shell a command runs in: which one, how it is started, and its environment */

import fs from "fs";
import path from "path";
import { TASK_ID_VAR } from "../runningTasks.js";

/** PowerShell 7 when it is installed, else Windows PowerShell 5.1 */
export function findPowerShell(): string {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "pwsh.exe");
    if (fs.existsSync(candidate)) return candidate;
  }
  return "powershell.exe";
}

/**
 * bash where it exists (models write [[ ]] and `source`, which dash, /bin/sh
 * on Debian and Ubuntu, does not run), else sh. The read-only check in
 * commandSafety.ts admits only syntax both read the same way.
 */
export function findPosixShell(
  exists: (file: string) => boolean = fs.existsSync
): string {
  return exists("/bin/bash") ? "/bin/bash" : "/bin/sh";
}

/**
 * Which shell runs commands, and how to run a script in it. Qwen3-Coder ran
 * its own UTF-8 test script with `powershell -File` (2026-09-28): Windows
 * PowerShell 5.1 read the file as ANSI and every ✓ came out as "âœ“".
 */
// "Each call starts a new shell": Bonsai 2 exported SPEND_PROFILE to a
// throwaway profile in one call and ran its test in the next, which fell
// back to the user's real profile and wrote a budget into it (g13 step 20,
// 2026-11-09).
export function shellGuidance(powershell: string): string {
  if (process.platform !== "win32") {
    return `with ${path.basename(findPosixShell())}. Run a script as ./name.sh or with its interpreter (python3 name.py, node name.js), never by piping a download into a shell.`;
  }
  return /pwsh\.exe$/i.test(powershell)
    ? "with PowerShell 7. Run a PowerShell script as .\\name.ps1 or pwsh -File name.ps1 - never powershell.exe or powershell -File, which start the older Windows PowerShell 5.1 and misread UTF-8 files."
    : "with Windows PowerShell 5.1, which has no && or || (run one command per call) and reads a script as ANSI unless the file starts with a UTF-8 byte order mark: keep scripts to plain ASCII.";
}

/**
 * Adapted from the Windows rules Codex gives its shell tool
 * (openai/codex, codex-rs/core/src/tools/handlers/shell_spec.rs).
 */
export const WINDOWS_RULES =
  " Windows rules: do not pass paths from one shell to another to delete or move them (such as listing in PowerShell and deleting with cmd /c) - use Remove-Item or Move-Item with -LiteralPath. Before any recursive delete or move, check that the full target path is inside the project folder.";

/**
 * The program and arguments that run a command. On Windows the command goes
 * in -EncodedCommand, which no quoting can break, with UTF-8 output and the
 * command's own exit code (PowerShell otherwise reports only 0 or 1).
 */
export function shellInvocation(
  command: string,
  platform: NodeJS.Platform,
  powershell: string,
  posixShell = "/bin/sh"
): { file: string; args: string[] } {
  if (platform !== "win32") {
    return { file: posixShell, args: ["-c", command] };
  }
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$OutputEncoding = [System.Text.Encoding]::UTF8",
    "$global:LASTEXITCODE = 0",
    command,
    "$shieldOk = $?",
    "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
    "if (-not $shieldOk) { exit 1 }",
  ].join("\n");
  return {
    file: powershell,
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-OutputFormat",
      "Text",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
  };
}

/**
 * Nothing waits for a person: no pagers, no credential prompts, test
 * runners in their run-once CI mode, no colour codes. core.fsmonitor=false
 * because a repository's own config could otherwise start a program on
 * `git status`.
 */
export function commandEnv(
  base: NodeJS.ProcessEnv,
  taskId?: string
): NodeJS.ProcessEnv {
  return {
    ...base,
    // What the command leaves running is found by this (runningTasks.ts)
    ...(taskId ? { [TASK_ID_VAR]: taskId } : {}),
    CI: "1",
    GIT_PAGER: "cat",
    PAGER: "cat",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.fsmonitor",
    GIT_CONFIG_VALUE_0: "false",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
  };
}

/**
 * Said after a command that started Windows PowerShell 5.1 when PowerShell 7
 * is there. Told in the tool description to use pwsh, Qwen3-Coder still
 * copied `powershell -ExecutionPolicy Bypass -File ...` from its own
 * earlier calls (2026-09-28) - it follows its history more than the
 * description - so the correction comes with the result it just saw.
 */
export function windowsPowerShellNote(
  command: string,
  powershell: string
): string {
  if (!/pwsh\.exe$/i.test(powershell)) return "";
  if (!/(^|[\s;&|(])powershell(\.exe)?(\s|$)/i.test(command)) return "";
  return "\n\n[Note: powershell.exe is the old Windows PowerShell 5.1. It reads a UTF-8 script without a byte order mark as ANSI, so characters such as ✓ come out garbled (âœ“). PowerShell 7 runs your commands: run a script as .\\name.ps1 or pwsh -File name.ps1 instead.]";
}
