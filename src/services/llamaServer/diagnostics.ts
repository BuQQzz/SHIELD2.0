/** Logs for test runs and hangs; each is off unless its variable is set */

import { execFileSync } from "child_process";
import fs from "fs";

/**
 * SHIELD_SERVER_LOG=<file>: llama-server's output and SHIELD's notes on its
 * requests, timestamped and appended there. Off by default; for finding the
 * hang, whose server output was otherwise only an in-memory tail.
 */
export function appendServerLog(line: string): void {
  const file = process.env.SHIELD_SERVER_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // A diagnostic only: never fail a reply over it
  }
}

/**
 * SHIELD_THOUGHT_LOG=<file>: each request's thinking and reply, one JSON line
 * per request. Off by default; for test runs that study how the model
 * decided, since its thinking is otherwise shown live and never kept.
 */
export function appendThoughtLog(entry: Record<string, unknown>): void {
  const file = process.env.SHIELD_THOUGHT_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(
      file,
      `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`
    );
  } catch {
    // A diagnostic only: never fail a reply over it
  }
}

/**
 * For the server log when a request stalls: the exact request, so it can be
 * sent again to a fresh server (with speculation on and off), and what each
 * llama-server thread is doing. The 2026-10-21 hangs spun one thread at
 * 100% CPU.
 */
export function logStallDetails(requestBody: object): void {
  const file = process.env.SHIELD_SERVER_LOG;
  if (!file) return;
  const saved = `${file}.stall-${Date.now()}.json`;
  try {
    fs.writeFileSync(saved, JSON.stringify(requestBody, null, 1));
    appendServerLog(`[SHIELD] the stalled request was saved to ${saved}`);
  } catch {
    // A diagnostic only
  }
  if (process.platform === "win32") return;
  try {
    const threads = execFileSync(
      "ps",
      ["-C", "llama-server", "-L", "-o", "pid,tid,pcpu,stat,wchan:24"],
      { encoding: "utf8", timeout: 3000 }
    );
    appendServerLog(`[SHIELD] llama-server threads:\n${threads.trimEnd()}`);
  } catch (error) {
    appendServerLog(
      `[SHIELD] llama-server threads unreadable (${(error as Error).message})`
    );
  }
}
