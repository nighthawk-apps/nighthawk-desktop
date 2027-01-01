export type MineThreadsSaveResult = {
  threads: number;
  saved: boolean;
};

/**
 * After a miner-thread prefs write: keep the attempted value on success,
 * restore the last saved value on failure.
 */
export function applyMineThreadsSave(
  savedThreads: number,
  attemptedThreads: number,
  ok: boolean,
): MineThreadsSaveResult {
  if (ok) return { threads: attemptedThreads, saved: true };
  return { threads: savedThreads, saved: false };
}

/** True when a finished save still matches the slider and the latest generation. */
export function isMineThreadsSaveCurrent(
  currentThreads: number,
  attemptedThreads: number,
  generation: number,
  saveGeneration: number,
): boolean {
  return generation === saveGeneration && currentThreads === attemptedThreads;
}

export type MineThreadsPersistResult = {
  attempted: number;
  ok: boolean;
  /** False when the slider or a newer persist superseded this attempt. */
  current: boolean;
  error?: unknown;
};

export type MineThreadsPersisterIo = {
  getDesiredThreads: () => number;
  saveThreads: (threads: number) => Promise<void>;
  onResult: (result: MineThreadsPersistResult) => void;
};

export type MineThreadsPersister = {
  /** Bump the generation when the slider moves so in-flight saves cannot clobber it. */
  noteChange: () => void;
  persist: () => Promise<void>;
  generation: () => number;
  isBusy: () => boolean;
};

/**
 * Serialize miner-thread prefs writes. Each persist() records the latest
 * desired count; completions update UI only when still current, and the loop
 * re-runs if a newer value arrived while a save was in flight.
 */
export function createMineThreadsPersister(io: MineThreadsPersisterIo): MineThreadsPersister {
  let generation = 0;
  let pending = false;
  let running: Promise<void> | null = null;

  async function saveOnce(): Promise<void> {
    const saveGeneration = generation;
    const attempted = io.getDesiredThreads();
    try {
      await io.saveThreads(attempted);
      const current = isMineThreadsSaveCurrent(
        io.getDesiredThreads(),
        attempted,
        generation,
        saveGeneration,
      );
      io.onResult({ attempted, ok: true, current });
      if (!current) pending = true;
    } catch (error) {
      const current = isMineThreadsSaveCurrent(
        io.getDesiredThreads(),
        attempted,
        generation,
        saveGeneration,
      );
      io.onResult({ attempted, ok: false, current, error });
      if (!current) pending = true;
    }
  }

  async function loop(): Promise<void> {
    try {
      while (pending) {
        pending = false;
        await saveOnce();
      }
    } finally {
      running = null;
    }
  }

  async function persist(): Promise<void> {
    generation += 1;
    pending = true;
    do {
      if (!running) running = loop();
      await running;
    } while (pending);
  }

  return {
    noteChange() {
      generation += 1;
    },
    persist,
    generation: () => generation,
    isBusy: () => pending || running !== null,
  };
}
