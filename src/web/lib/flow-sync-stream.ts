export const FLOW_COLUMNS = 27;
export const ESTIMATED_COMPACT_BLOCK_BYTES = 768;
export const PEDERSEN_HASHES_PER_BLOCK = 8;
/** Light "in flight" fill, in dots out of 8, while only the handshake is running. */
export const STARTUP_FLIGHT_LEVELS = [1, 2, 3, 2];

export interface FlowStreamColumn {
  download: number;
  pedersen: number;
  unifomr: number;
}

interface FlowStreamSample {
  download: number;
  pedersen: number;
  unifomr: number;
  /** Absolute startup-flight fill (0..1); not normalized against measured peaks. */
  flight?: number;
}

const ZERO: FlowStreamSample = { download: 0, pedersen: 0, unifomr: 0 };

export function flowOmrWeight(unifomr: boolean, statusMessage: string): number {
  if (!unifomr) return 0;
  const message = statusMessage.toLowerCase();
  if (
    message.includes("digest") ||
    message.includes("pir") ||
    message.includes("clue") ||
    message.includes("2/2") ||
    message.includes("det-key") ||
    message.includes("unifomr")
  ) {
    return 0.75;
  }
  return 0.4;
}

export function normalizeFlowColumns(samples: FlowStreamSample[]): FlowStreamColumn[] {
  const downloadPeak = Math.max(...samples.map((s) => s.download), 1e-6);
  const lowerPeak = Math.max(...samples.map((s) => s.pedersen + s.unifomr), 1e-6);
  return samples.map((sample) => {
    const lower = sample.pedersen + sample.unifomr;
    const height = lower / lowerPeak;
    const omrShare = lower > 0 ? sample.unifomr / lower : 0;
    return {
      download: Math.max(sample.flight ?? 0, Math.min(1, sample.download / downloadPeak)),
      pedersen: Math.min(1, height * (1 - omrShare)),
      unifomr: Math.min(1, height * omrShare),
    };
  });
}

/**
 * Startup flight: while a connection is coming up and the height has not moved
 * yet, `startupFlight = true` steps a light fill through the upper half so the
 * strip is never blank. The lower (work) half stays empty, so it never looks
 * like chain height moved. The first real progress switches to the measured rate.
 */
export class FlowStreamSampler {
  private history: FlowStreamSample[] = Array.from({ length: FLOW_COLUMNS }, () => ({ ...ZERO }));
  private lastHeight: number | null = null;
  private lastMs: number | null = null;
  private pendingHashes = 0;
  private sawProgress = false;
  private flightStep = 0;

  reset(): void {
    this.history = Array.from({ length: FLOW_COLUMNS }, () => ({ ...ZERO }));
    this.lastHeight = null;
    this.lastMs = null;
    this.pendingHashes = 0;
    this.sawProgress = false;
    this.flightStep = 0;
  }

  /**
   * Re-anchor the height baseline without touching flight or history, e.g. when the first real
   * wallet snapshot replaces the placeholder height 0 of the "Connecting…" strip. The next
   * `ingest` measures movement from here, so the hand-off is not mistaken for progress.
   */
  rebase(scannedHeight: number, nowMs: number): void {
    this.lastHeight = scannedHeight;
    this.lastMs = nowMs;
  }

  /** True while the strip shows the startup fill instead of a measured rate. */
  get inStartupFlight(): boolean {
    return !this.sawProgress;
  }

  private pushFlight(): void {
    const level = STARTUP_FLIGHT_LEVELS[this.flightStep % STARTUP_FLIGHT_LEVELS.length];
    this.flightStep += 1;
    this.history.shift();
    this.history.push({ ...ZERO, flight: level / 8 });
  }

  snapshot(): FlowStreamColumn[] {
    return normalizeFlowColumns(this.history);
  }

  ingest(
    scannedHeight: number,
    unifomr: boolean,
    statusMessage: string,
    nowMs: number,
    startupFlight = false,
  ): FlowStreamColumn[] {
    const previousHeight = this.lastHeight;
    const previousMs = this.lastMs;
    this.lastHeight = scannedHeight;
    this.lastMs = nowMs;
    if (previousHeight === null || previousMs === null) {
      if (startupFlight) this.pushFlight();
      return this.snapshot();
    }
    const dt = Math.max(0.05, (nowMs - previousMs) / 1000);
    const blocks = Math.max(0, scannedHeight - previousHeight);
    if (blocks > 0) this.sawProgress = true;
    if (startupFlight && !this.sawProgress) {
      this.pushFlight();
      return this.snapshot();
    }
    const download = (blocks * ESTIMATED_COMPACT_BLOCK_BYTES) / dt;
    this.pendingHashes += blocks * PEDERSEN_HASHES_PER_BLOCK;
    const drainFrac = Math.min(0.45, dt / 0.9);
    const drained = this.pendingHashes * drainFrac;
    this.pendingHashes -= drained;
    const hashRate = drained / dt;
    const omrWeight = flowOmrWeight(unifomr, statusMessage);
    this.history.shift();
    this.history.push({
      download,
      pedersen: hashRate * (1 - omrWeight),
      unifomr: hashRate * omrWeight,
    });
    return this.snapshot();
  }
}
