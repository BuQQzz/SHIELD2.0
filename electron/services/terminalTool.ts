/**
 * run_command: the model's terminal in Code sessions (main process only)
 *
 * Runs one command in the session's project folder - PowerShell on
 * Windows - and returns its output and exit code. Models could not test
 * what they wrote: Qwen's lint-scripts.ps1 crashed on the one path that
 * mattered (2026-09-26). And a filtered command (git diff, Select-String, a
 * test run) can replace reading whole files.
 *
 * Which commands run without asking is decided in the renderer, with every
 * other permission (src/config/commandSafety.ts); this file only runs them.
 * There is no input - stdin is closed, so a command that prompts fails
 * instead of waiting. A command ends on its own within its timeout, or runs
 * in the background as a job (backgroundJobs.ts); Stop ends it and
 * everything it started.
 */

import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import path from "path";
import { StringDecoder } from "string_decoder";
import type { MCPToolResult } from "./MCPServerConfig.js";
import {
  COMMAND_OUTPUT_TOOL,
  COMMAND_OUTPUT_TOOL_NAME,
  jobOutput,
  startJob,
  STOP_COMMAND_TOOL,
  STOP_COMMAND_TOOL_NAME,
  stopAllJobs,
  stopJob,
} from "./backgroundJobs.js";
import { leftoverNote, newTaskId, settledLeftovers } from "./runningTasks.js";
import {
  persistentScript,
  shellFolder,
  shellStateBase,
} from "./terminal/shellState.js";
import {
  WINDOWS_RULES,
  commandEnv,
  findPosixShell,
  findPowerShell,
  shellGuidance,
  shellInvocation,
  windowsPowerShellNote,
} from "./terminal/shells.js";
import {
  OUTPUT_HEAD_CHARS,
  OUTPUT_TAIL_CHARS,
  OutputCollector,
  formatRun,
  seconds,
} from "./terminal/commandOutput.js";
import { killTree } from "./terminal/killTree.js";

export { killTree } from "./terminal/killTree.js";

export {
  clearShellState,
  persistentScript,
  shellFolder,
  shellStateBase,
} from "./terminal/shellState.js";

export {
  commandEnv,
  findPosixShell,
  findPowerShell,
  shellInvocation,
  windowsPowerShellNote,
} from "./terminal/shells.js";

export {
  MAX_FAILURE_LINES,
  OUTPUT_HEAD_CHARS,
  OUTPUT_TAIL_CHARS,
  OutputCollector,
  failureLines,
  formatRun,
} from "./terminal/commandOutput.js";

export const TERMINAL_SERVER_NAME = "terminal";

export const RUN_COMMAND_TOOL_NAME = "run_command";

export const DEFAULT_TIMEOUT_SECONDS = 120;

export const MAX_TIMEOUT_SECONDS = 600;

export function isTerminalTool(name: string): boolean {
  return (
    name === RUN_COMMAND_TOOL_NAME ||
    name === COMMAND_OUTPUT_TOOL_NAME ||
    name === STOP_COMMAND_TOOL_NAME
  );
}

/** The terminal server's tools: run_command and its background jobs */
export function terminalTools(powershell = findPowerShell()) {
  return [runCommandTool(powershell), COMMAND_OUTPUT_TOOL, STOP_COMMAND_TOOL];
}

/** A terminal tool call, by name. Never throws. */
export function callTerminalTool(
  tool: string,
  args: Record<string, unknown>,
  cwd: string | null
): Promise<MCPToolResult> {
  if (tool === COMMAND_OUTPUT_TOOL_NAME) return jobOutput(args);
  if (tool === STOP_COMMAND_TOOL_NAME) {
    return Promise.resolve(stopJob(args, killTree));
  }
  return runCommand(args, cwd);
}

export function runCommandTool(powershell = findPowerShell()) {
  return {
    name: RUN_COMMAND_TOOL_NAME,
    description: `Run a command in the project folder and get its output and exit code. Commands run ${shellGuidance(powershell)} Use it to run the project's tests, a script you wrote or changed, a build or a linter, and to look around with git (git status, git diff, git log) or search the files (${process.platform === "win32" ? "Select-String" : "grep -rn"}). Commands run at once, except one that deletes files, which waits for the user to allow it, showing them your reason. ${process.platform === "win32" ? "Each call starts a new shell in the project folder: a cd, export or variable from one call is gone in the next, so set what a command needs in that same call." : "The shell keeps its state between calls, like a terminal: a cd, an export or an activated virtualenv carries over to your next command. A chat's shell starts in the project folder."} The command must finish on its own: no watch modes or prompts for input. To keep one running, such as a server to try with curl, set background: true instead of using & or nohup: SHIELD keeps its output for command_output. It keeps running after your turn: stop it with stop_command when you are done. Output is cut to its first ${OUTPUT_HEAD_CHARS.toLocaleString("en-US")} and last ${OUTPUT_TAIL_CHARS.toLocaleString("en-US")} characters.${process.platform === "win32" ? WINDOWS_RULES : ""}`,
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: 'The command to run, e.g. "npm test" or "git diff"',
        },
        reason: {
          type: "string",
          description:
            'One plain sentence for the user: what the command will do, including what any script it runs does, e.g. "Runs the unit tests" or "Runs integration-test.ps1, which loads set-radio.ps1 and switches the Wi-Fi radio on"',
        },
        timeout_seconds: {
          type: "number",
          description: `Stop the command after this many seconds (default ${DEFAULT_TIMEOUT_SECONDS}, at most ${MAX_TIMEOUT_SECONDS})`,
        },
        background: {
          type: "boolean",
          description:
            "Keep it running and return at once with a job number, for a server or watcher. Stop it with stop_command when you are done.",
        },
      },
      required: ["command", "reason"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  };
}

export function clampTimeout(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_TIMEOUT_SECONDS;
  }
  return Math.min(MAX_TIMEOUT_SECONDS, Math.max(1, Math.round(value)));
}

const fail = (error: string): MCPToolResult => ({ success: false, error });

const running = new Set<ChildProcess>();

const stoppedByUser = new WeakSet<ChildProcess>();

/** The user pressed Stop, or SHIELD is closing. Returns how many were running. */
export function stopRunningCommands(): number {
  const count = running.size;
  for (const child of running) {
    stoppedByUser.add(child);
    killTree(child);
  }
  return count;
}

/** SHIELD is closing: its own background jobs end. Returns how many ran. */
export function stopBackgroundJobs(): number {
  return stopAllJobs(killTree);
}

/** Where the shell is now, when a cd left it outside the project folder's top */
export function folderNote(folder: string | null): string {
  return folder ? `\n[The shell is now in ${folder}.]` : "";
}

/** Run a command. Never throws: failures come back as tool errors. */
export function runCommand(
  args: Record<string, unknown>,
  cwd: string | null
): Promise<MCPToolResult> {
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command) return Promise.resolve(fail('run_command needs a "command"'));
  if (!cwd) {
    return Promise.resolve(
      fail(
        "No project folder is open, so there is nowhere to run commands. Tell the user to choose a project folder for this session."
      )
    );
  }

  const timeout = clampTimeout(args.timeout_seconds);
  const powershell = findPowerShell();
  const persistent = process.platform !== "win32";
  const stateBase = shellStateBase(cwd, args.shell_session);
  if (persistent) fs.mkdirSync(path.dirname(stateBase), { recursive: true });
  const background = args.background === true;
  const { file, args: shellArgs } = persistent
    ? {
        file: findPosixShell(),
        args: ["-c", persistentScript(stateBase, !background)],
      }
    : shellInvocation(command, process.platform, powershell, findPosixShell());
  const withCommand = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
    persistent ? { ...env, SHIELD_COMMAND: command } : env;
  if (background) {
    return startJob(
      command,
      { file, args: shellArgs },
      cwd,
      withCommand(commandEnv(process.env)),
      { spawn, kill: killTree }
    );
  }
  const started = Date.now();
  const taskId = newTaskId();

  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(file, shellArgs, {
        cwd,
        env: withCommand(commandEnv(process.env, taskId)),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        // Its own process group, so the whole tree can be ended
        detached: process.platform !== "win32",
      });
    } catch (error) {
      resolve(
        fail(
          `Could not start the command: ${error instanceof Error ? error.message : String(error)}`
        )
      );
      return;
    }
    running.add(child);

    const output = new OutputCollector();
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder("utf8");
      stream?.on("data", (chunk: Buffer) => output.push(decoder.write(chunk)));
      stream?.on("end", () => output.push(decoder.end()));
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeout * 1000);

    let settled = false;
    const finish = (result: MCPToolResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running.delete(child);
      resolve(result);
    };

    child.on("error", (error) =>
      finish(fail(`Could not start the command: ${error.message}`))
    );
    child.on("close", async (code) => {
      const elapsed = Date.now() - started;
      const text = output.toString();
      const soFar = text ? `\nOutput so far:\n${text}` : "";
      if (stoppedByUser.has(child)) {
        finish(fail(`Stopped by the user after ${seconds(elapsed)}.${soFar}`));
      } else if (timedOut) {
        finish(
          fail(
            `Stopped after ${timeout} s: the command did not finish. Commands must end on their own - servers, watch modes and prompts for input are not supported. For a long test run, pass a larger timeout_seconds (at most ${MAX_TIMEOUT_SECONDS}).${soFar}`
          )
        );
      } else {
        // What it left running (nohup ... &) goes on Tasks running, and
        // the model is told it is still going (runningTasks.ts)
        const still = await settledLeftovers(
          taskId,
          child.pid,
          command,
          started
        );
        finish({
          success: true,
          data: {
            content: [
              {
                type: "text",
                text:
                  formatRun(code, elapsed, text) +
                  windowsPowerShellNote(command, powershell) +
                  leftoverNote(still) +
                  folderNote(persistent ? shellFolder(stateBase, cwd) : null),
              },
            ],
          },
        });
      }
    });
  });
}
