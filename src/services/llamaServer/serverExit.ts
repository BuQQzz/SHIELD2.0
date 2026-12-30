/** How a llama-server process ends: by itself, out of GPU memory, or stopped */

import type { ChildProcess } from "child_process";

/** Over, by itself or by a signal: a crash leaves no exit code */
export function hasEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode != null;
}

/** The server ended before it was ready */
export class ServerEndedEarly extends Error {}

/** A model that did not fit; the message is shown in the chat screen */
export class OutOfGpuMemory extends ServerEndedEarly {
  constructor() {
    super(
      "There is not enough free graphics memory for this model. Close other programs that use the graphics card, or choose a smaller context size, then load it again."
    );
  }
}

/** Whether a line of the server's log says it ran out of GPU memory */
export function ranOutOfGpuMemory(line: string): boolean {
  return /out of memory|failed to allocate (CUDA|Vulkan|Metal|compute)|unable to allocate \w+ buffer/i.test(
    line
  );
}

/** Waits for the process to end, at most `ms`; whether it has */
export async function waitForEnd(
  child: ChildProcess,
  ms: number
): Promise<boolean> {
  if (hasEnded(child)) return true;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  return hasEnded(child);
}

/**
 * Stops the process. A frozen server never acts on SIGTERM: it was left
 * running, holding the GPU, with its pid file gone (2026-12-29)
 */
export async function endProcess(child: ChildProcess): Promise<void> {
  if (hasEnded(child)) return;
  const ended = waitForEnd(child, 3000);
  child.kill();
  if (await ended) return;
  const killed = waitForEnd(child, 5000);
  child.kill("SIGKILL");
  await killed;
}
