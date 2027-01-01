import {
  SYNC_POLL_SURFACE_AFTER,
  recordSyncPollFailure,
  recordSyncPollSuccess,
} from "./sync-poll.ts";

function eq(actual: unknown, expected: unknown, what: string) {
  if (actual !== expected) {
    throw new Error(`${what}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

eq(SYNC_POLL_SURFACE_AFTER, 3, "surface after three consecutive poll failures");

let consecutive = 0;
for (let i = 1; i < SYNC_POLL_SURFACE_AFTER; i++) {
  const step = recordSyncPollFailure(consecutive);
  consecutive = step.consecutive;
  eq(step.consecutive, i, `failure ${i} count`);
  eq(step.surface, false, `failure ${i} stays quiet`);
}

const surfaced = recordSyncPollFailure(consecutive);
eq(surfaced.consecutive, SYNC_POLL_SURFACE_AFTER, "third failure count");
eq(surfaced.surface, true, "third consecutive poll failure surfaces");

const again = recordSyncPollFailure(surfaced.consecutive);
eq(again.surface, true, "later failures keep the error surfaced");

const reset = recordSyncPollSuccess();
eq(reset.consecutive, 0, "success clears the streak");
eq(reset.surface, false, "success does not surface an error");

const afterReset = recordSyncPollFailure(reset.consecutive);
eq(afterReset.surface, false, "a single failure after success stays quiet");

console.log("sync-poll.test.ts ok");
