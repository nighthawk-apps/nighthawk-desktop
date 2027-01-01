import {
  applyMineThreadsSave,
  createMineThreadsPersister,
  isMineThreadsSaveCurrent,
} from "./mine-threads.ts";

function eq(actual: unknown, expected: unknown, what: string) {
  if (actual !== expected) {
    throw new Error(`${what}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

const saved = applyMineThreadsSave(8, 16, true);
eq(saved.threads, 16, "successful save keeps the attempted thread count");
eq(saved.saved, true, "successful save is marked saved");

const failed = applyMineThreadsSave(8, 16, false);
eq(failed.threads, 8, "failed save restores the last saved thread count");
eq(failed.saved, false, "failed save is not marked saved");

eq(isMineThreadsSaveCurrent(16, 16, 3, 3), true, "matching slider and generation is current");
eq(isMineThreadsSaveCurrent(24, 16, 3, 3), false, "a moved slider supersedes the in-flight save");
eq(isMineThreadsSaveCurrent(16, 16, 4, 3), false, "a newer generation supersedes the in-flight save");

type Harness = {
  threads: number;
  savedThreads: number;
  disk: number;
  error: boolean;
  writes: number[];
  inFlight: number;
  maxInFlight: number;
  persister: ReturnType<typeof createMineThreadsPersister>;
};

function harness(opts: {
  delayMs?: (threads: number) => number;
  fail?: (threads: number) => boolean;
}): Harness {
  const state: Harness = {
    threads: 12,
    savedThreads: 12,
    disk: 12,
    error: false,
    writes: [],
    inFlight: 0,
    maxInFlight: 0,
    persister: null as unknown as Harness["persister"],
  };
  state.persister = createMineThreadsPersister({
    getDesiredThreads: () => state.threads,
    saveThreads: async (threads) => {
      state.inFlight += 1;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      state.writes.push(threads);
      try {
        await delay(opts.delayMs?.(threads) ?? 0);
        if (opts.fail?.(threads)) throw new Error(`save ${threads} failed`);
        state.disk = threads;
      } finally {
        state.inFlight -= 1;
      }
    },
    onResult: ({ attempted, ok, current }) => {
      if (ok) state.savedThreads = attempted;
      if (!current) return;
      const next = applyMineThreadsSave(state.savedThreads, attempted, ok);
      state.threads = next.threads;
      state.error = !ok;
    },
  });
  return state;
}

{
  const state = harness({ delayMs: (n) => (n === 16 ? 40 : 0) });
  state.threads = 16;
  state.persister.noteChange();
  const first = state.persister.persist();
  await delay(10);
  state.threads = 24;
  state.persister.noteChange();
  const second = state.persister.persist();
  await Promise.all([first, second]);
  eq(state.threads, 24, "overlapping success must not snap the slider back to 16");
  eq(state.disk, 24, "overlapping saves must leave the newer mineThreads on disk");
  eq(state.savedThreads, 24, "savedThreads follows the latest successful write");
  eq(state.maxInFlight, 1, "saves must be serialized so an older write cannot finish last");
  eq(state.error, false, "successful latest save clears the error flag");
}

{
  const state = harness({
    delayMs: (n) => (n === 16 ? 40 : 0),
    fail: (n) => n === 16,
  });
  state.threads = 16;
  state.persister.noteChange();
  const first = state.persister.persist();
  await delay(10);
  state.threads = 24;
  state.persister.noteChange();
  await first;
  eq(state.threads, 24, "a failed stale save must not revert the slider to savedThreads");
  eq(state.disk, 24, "persist re-runs and saves the newer value after a stale failure");
  eq(state.savedThreads, 24, "savedThreads follows the newer successful write");
  eq(state.error, false, "follow-up success clears a stale failure");
}

{
  const state = harness({ fail: () => true });
  state.threads = 16;
  state.persister.noteChange();
  await state.persister.persist();
  eq(state.threads, 12, "a current failed save still reverts to savedThreads");
  eq(state.error, true, "a current failed save surfaces the error");
  eq(state.disk, 12, "a failed save does not change disk");
}

{
  const state = harness({ delayMs: (n) => (n === 16 ? 40 : 0) });
  state.threads = 16;
  state.persister.noteChange();
  const first = state.persister.persist();
  await delay(10);
  state.threads = 24;
  state.persister.noteChange();
  await first;
  eq(state.disk, 24, "persist waits until a newer value that arrived in flight is saved");
  eq(state.threads, 24, "awaiting persist keeps the newer slider value");
}

console.log("mine-threads.test.ts ok");
