/** A chat's shell: the folder it is in and its variables, kept between commands */

import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * The shell's state between commands (Linux and macOS): each command still
 * runs in a process of its own, so a timeout, Stop and Tasks running work
 * as before, but it starts in the folder and with the exported variables
 * the last one left - a cd, an export, an activated virtualenv carry over,
 * as in the terminals models are trained on (the user's call, 2026-11-24).
 * Bonsai 2 had exported a profile path in one call and run its test in
 * the next, which then wrote to the real profile (g13 step 20, 2026-11-09).
 * One state per chat (`shell_session`, set by the app) and project folder.
 */
const SHELL_STATE_DIR = path.join(os.tmpdir(), `shield-shell-${process.pid}`);

/** Where one chat's shell keeps its folder (.cwd) and variables (.env) */
export function shellStateBase(cwd: string, session: unknown): string {
  const key = createHash("sha1")
    .update(`${cwd}\0${typeof session === "string" ? session : ""}`)
    .digest("hex")
    .slice(0, 16);
  return path.join(SHELL_STATE_DIR, key);
}

/** A single-quoted sh word */
function shQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The script that runs `$SHIELD_COMMAND` in the saved folder with the
 * saved variables, then saves both (unless `save` is false: a background
 * job). SHIELD's own variables and the shell's bookkeeping are not saved.
 */
export function persistentScript(stateBase: string, save = true): string {
  const s = shQuote(stateBase);
  return [
    `__shield_s=${s}`,
    `[ -f "$__shield_s.env" ] && . "$__shield_s.env" >/dev/null 2>&1`,
    `[ -f "$__shield_s.cwd" ] && cd "$(cat "$__shield_s.cwd")" 2>/dev/null`,
    `eval "$SHIELD_COMMAND"`,
    ...(save
      ? [
          `__shield_status=$?`,
          `pwd > "$__shield_s.cwd" 2>/dev/null`,
          `export -p | grep -v -E '^(declare -x|export) (SHIELD_|PWD=|OLDPWD=|SHLVL=|_=|__shield)' > "$__shield_s.env" 2>/dev/null`,
          `exit $__shield_status`,
        ]
      : []),
  ].join("\n");
}

/** The folder a chat's shell is in now, or null when it has not moved */
export function shellFolder(
  stateBase: string,
  projectFolder: string
): string | null {
  try {
    const now = fs.readFileSync(`${stateBase}.cwd`, "utf8").trim();
    return now && path.resolve(now) !== path.resolve(projectFolder)
      ? now
      : null;
  } catch {
    return null;
  }
}

/** SHIELD is closing: the saved shell states go */
export function clearShellState(): void {
  try {
    fs.rmSync(SHELL_STATE_DIR, { recursive: true, force: true });
  } catch {
    // Temporary files only
  }
}
