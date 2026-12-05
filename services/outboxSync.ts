import { syncOutboxOnly } from './syncService';

/**
 * Process pending outbox entries by sending them to the backend with Firebase auth.
 * Delegates to syncOutboxOnly so there is one authenticated, idempotent outbox pipeline.
 */
export async function processOutbox(): Promise<{ success: boolean; pushed?: number; failed?: number; error?: string }> {
  return syncOutboxOnly();
}
