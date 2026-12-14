/**
 * Which terminal commands may run without asking
 *
 * In Plan and Read-only, run_command (electron/services/terminalTool.ts)
 * runs a command only when it can only look: git status, diff and log,
 * listing, reading and searching files; any other is recorded, not run.
 * In Ask and Auto every command runs and only one that deletes asks
 * (deletingCommand.ts; the user's call, 2026-11-24, replacing the
 * 2026-09-26 rule that asked for every command that could change
 * anything).
 *
 * The check errs towards asking. A command it cannot fully read - a second
 * command, a redirect, a variable, an expression, a path outside the
 * project folder - asks, however harmless it looks. Adding a command here
 * means it can run with nobody watching, so it must not be able to change
 * anything or read outside the project folder.
 */

import { hostOs, type HostOs } from "../utils/platform";
import {
  UNSAFE,
  hasControlCharacter,
  shCommands,
  stages,
} from "./commands/commandParsing";

import {
  isReadOnlyPosixStage,
  isReadOnlyStage,
} from "./commands/readOnlyCommands";

export { leavesFolder } from "./commands/folderPaths";
export { scriptsInCommand } from "./commands/scriptsInCommand";

export const TERMINAL_SERVER_NAME = "terminal";

export const RUN_COMMAND_TOOL_NAME = "run_command";

/** Background jobs (electron/services/backgroundJobs.ts): cloud models only */
export const COMMAND_OUTPUT_TOOL_NAME = "command_output";

export const STOP_COMMAND_TOOL_NAME = "stop_command";

export const JOB_TOOL_NAMES = new Set([
  COMMAND_OUTPUT_TOOL_NAME,
  STOP_COMMAND_TOOL_NAME,
]);

/**
 * True when the command can only read inside the project folder. `os`
 * selects the shell's rules: PowerShell on Windows, sh elsewhere. Given
 * the project `folder`, full paths inside it are allowed in sh (on Windows
 * a drive's ":" already makes a command ask).
 */
export function isReadOnlyCommand(
  command: string,
  os: HostOs = hostOs(),
  folder?: string
): boolean {
  const posix = os !== "windows";
  const text = command.trim();
  if (!text || hasControlCharacter(text)) return false;
  if (!posix && UNSAFE.test(text)) return false;
  const parsed = posix ? shCommands(text) : stages(text);
  return (
    parsed !== null &&
    parsed.every((words) =>
      posix ? isReadOnlyPosixStage(words, folder) : isReadOnlyStage(words)
    )
  );
}
