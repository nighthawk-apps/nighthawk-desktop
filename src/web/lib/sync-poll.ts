/** Consecutive background `walletLightSync` failures before the shell banner changes. */
export const SYNC_POLL_SURFACE_AFTER = 3;

export type SyncPollFailureState = {
  consecutive: number;
  surface: boolean;
};

/** Count one failed poll. Surface the error once the streak reaches the threshold. */
export function recordSyncPollFailure(consecutive: number): SyncPollFailureState {
  const next = consecutive + 1;
  return { consecutive: next, surface: next >= SYNC_POLL_SURFACE_AFTER };
}

/** A successful poll clears the failure streak. */
export function recordSyncPollSuccess(): SyncPollFailureState {
  return { consecutive: 0, surface: false };
}
