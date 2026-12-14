/** Live progress of a reply, passed to the page at a rate it can render */

import type { ChatProgress } from "../../types/electron";

/** Live progress reaches the page at most this often while writing */
const PROGRESS_INTERVAL_MS = 150;

/**
 * Progress, throttled while the reply is written. One store update per
 * token re-rendered the page for each, and it fell up to 28 s behind a
 * 1,770-token reply (2026-09-25). The counts animate between updates. The
 * first report of each phase always passes, so the status changes at once;
 * reading and summarising reports are rare enough to pass straight through.
 */
export function throttleProgress(
  setProgress: (progress: ChatProgress) => void
): (progress: ChatProgress) => void {
  let last = 0;
  let lastPhase: ChatProgress["phase"] | null = null;
  return (progress) => {
    const now = performance.now();
    if (
      progress.phase === "writing" &&
      lastPhase === "writing" &&
      now - last < PROGRESS_INTERVAL_MS
    ) {
      return;
    }
    last = now;
    lastPhase = progress.phase;
    setProgress(progress);
  };
}
