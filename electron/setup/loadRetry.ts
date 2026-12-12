/** Chromium net errors a reload can fix: the network changed or dropped mid-load */
const TRANSIENT_LOAD_ERRORS = new Set([
  -21, // ERR_NETWORK_CHANGED
  -106, // ERR_INTERNET_DISCONNECTED
  -101, // ERR_CONNECTION_RESET
]);
const MAX_LOAD_RETRIES = 3;

/** Whether a failed page load is worth loading again */
export function shouldRetryLoad(
  code: number,
  isMainFrame: boolean,
  retriesSoFar: number
): boolean {
  return (
    isMainFrame &&
    TRANSIENT_LOAD_ERRORS.has(code) &&
    retriesSoFar < MAX_LOAD_RETRIES
  );
}
