import { isCommandReconciliation } from "../authority/commandCoordinator.js";

/** Reconciliation already scheduled a replacement boot using the retained archive. The old
 * boot must not dispose that archive or place a fatal panel over its replacement. */
export async function runBootAttempt(
  launch: () => Promise<void>,
  onFailure: (error: unknown) => Promise<void>,
): Promise<void> {
  try { await launch(); }
  catch (error) {
    if (!isCommandReconciliation(error)) await onFailure(error);
  }
}
