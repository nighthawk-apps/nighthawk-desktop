export type MaybeMissedRecoveryResult = "cancelled" | "recovered";

export interface MaybeMissedRecoveryDeps {
  /** True only when the user confirms switching off UnifOMR v4. */
  confirmSwitch: () => Promise<boolean>;
  disableUnifomrV4: () => Promise<void>;
  rescan: () => Promise<void>;
}

/**
 * Recover a MaybeMissed payment notice.
 * UnifOMR v4 stays on unless `confirmSwitch` returns true; cancel does not rescan.
 */
export async function recoverMaybeMissedNotice(
  deps: MaybeMissedRecoveryDeps,
): Promise<MaybeMissedRecoveryResult> {
  if (!(await deps.confirmSwitch())) return "cancelled";
  await deps.disableUnifomrV4();
  await deps.rescan();
  return "recovered";
}
