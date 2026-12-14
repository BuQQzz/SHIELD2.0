/** Message ids: the time, and a counter for ids made in the same millisecond */

/**
 * Generate a unique message ID
 */
let messageIdCounter = 0;

export function generateMessageId(): string {
  return `${Date.now()}-${messageIdCounter++}`;
}
