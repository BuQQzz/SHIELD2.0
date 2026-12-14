import { execFileSync } from "child_process";
import fs from "fs";

/**
 * Stop a llama-server left running by a previous SHIELD that crashed. Only
 * kills the recorded PID if it still is a llama-server process.
 */
export function killOrphanedServer(pidFile: string): void {
  let pid: number;
  try {
    pid = Number(fs.readFileSync(pidFile, "utf8"));
  } catch {
    return;
  }
  try {
    if (process.platform === "win32") {
      const listing = execFileSync(
        "tasklist",
        ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"],
        { encoding: "utf8", windowsHide: true }
      );
      if (listing.toLowerCase().includes("llama-server")) {
        process.kill(pid);
        console.log(`[ModelRuntime] Stopped orphaned llama-server ${pid}`);
      }
    }
  } catch (error) {
    console.warn("[ModelRuntime] Could not check orphaned server:", error);
  }
  fs.rmSync(pidFile, { force: true });
}
