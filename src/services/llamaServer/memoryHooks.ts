/**
 * SHIELD's memory notes (src/config/memoryNotes.ts), set by the main
 * process: the project's notes the summary note request asks about, and
 * what is done with the note once written (electron/ipc/memoryHandlers.ts)
 */
export interface MemoryHooks {
  notesToCheck: () => Promise<{ id: string; text: string }[]>;
  onNote: (note: string, checked: { id: string; text: string }[]) => void;
}

let hooks: MemoryHooks | null = null;

export function setMemoryHooks(next: MemoryHooks | null): void {
  hooks = next;
}

/**
 * Whether memory may go to a hosted model (ProviderStore.sharesMemory),
 * asked when a summary is written so a change in Settings counts at once.
 * Unset, no hosted model gets it.
 */
let sharing: ((providerId: string, model: string) => boolean) | null = null;

export function setMemorySharing(
  check: ((providerId: string, model: string) => boolean) | null
): void {
  sharing = check;
}

export function getMemoryHooks(): MemoryHooks | null {
  return hooks;
}

/** Whether memory may go to this hosted model; false when unset */
export function sharesMemory(providerId: string, model: string): boolean {
  return sharing?.(providerId, model) ?? false;
}
