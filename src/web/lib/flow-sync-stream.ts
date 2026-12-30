/**
 * Sync "flow" grid: four rows of eight dots, one row per sync stage.
 *
 *   network  bytes per second downloaded (compact blocks)
 *   decrypt  trial decryption of new outputs
 *   tree     Merkle (Pedersen) hashing of new commitments
 *   omr      UnifOMR clue and PIR work (empty in trial-decrypt sync)
 *
 * Each dot is empty, tinted or filled. Filled dots are the stage's current rate
 * against its own peak over the last [FLOW_WINDOW] seconds; tinted dots hold the
 * recent peak, like an audio meter. Work rows drain a backlog, so decryption and
 * hashing visibly trail a download burst.
 */
export const FLOW_ROWS = ["network", "decrypt", "tree", "omr"] as const;
export type FlowRowName = (typeof FLOW_ROWS)[number];
export const FLOW_DOTS = 8;
/** Columns of history each row is normalized against. */
export const FLOW_WINDOW = 60;
/** Milliseconds per column: the wave samples this often and keeps flowing while work moves. */
export const FLOW_COLUMN_MS = 100;
/** How long the last measured rate keeps the wave flowing after an update; then it pauses. */
export const FLOW_ACTIVE_HOLD_MS = 1500;
/** Seconds the window spans, for the left-hand label. */
export const FLOW_WINDOW_SECONDS = Math.round((FLOW_WINDOW * FLOW_COLUMN_MS) / 1000);
/** Samples a peak stays tinted. */
export const PEAK_HOLD = 3;
export const ESTIMATED_COMPACT_BLOCK_BYTES = 768;
export const PEDERSEN_HASHES_PER_BLOCK = 8;
export const OUTPUTS_PER_BLOCK = 2;

export interface FlowRow {
  /** Current rate, 0..1 of the row's recent peak. */
  level: number;
  /** Held recent peak, 0..1. Always >= level. */
  peak: number;
}

export interface FlowGrid {
  rows: Record<FlowRowName, FlowRow>;
  /**
   * Startup scan position (0..7) while the connection comes up and the height
   * has not moved; null once real progress arrives. Drawn tinted only, so it
   * never looks like work.
   */
  flight: number | null;
}

type Raw = Record<FlowRowName, number>;
const ZERO: Raw = { network: 0, decrypt: 0, tree: 0, omr: 0 };

export function flowOmrWeight(unifomr: boolean, statusMessage: string): number {
  if (!unifomr) return 0;
  const message = statusMessage.toLowerCase();
  if (
    message.includes("digest") ||
    message.includes("pir") ||
    message.includes("compact") ||
    message.includes("session") ||
    message.includes("clue") ||
    message.includes("2/2") ||
    message.includes("det-key") ||
    message.includes("unifomr")
  ) {
    return 0.75;
  }
  return 0.4;
}

/** Normalize the newest sample of each row against that row's window peak. */
export function gridFromHistory(history: Raw[], flight: number | null): FlowGrid {
  const rows = {} as Record<FlowRowName, FlowRow>;
  for (const name of FLOW_ROWS) {
    const peak = Math.max(...history.map((s) => s[name]), 1e-9);
    const recent = history.slice(-PEAK_HOLD).map((s) => Math.min(1, s[name] / peak));
    const level = recent[recent.length - 1] ?? 0;
    rows[name] = { level, peak: Math.max(level, ...recent) };
  }
  return { rows, flight };
}

export class FlowStreamSampler {
  private history: Raw[] = Array.from({ length: FLOW_WINDOW }, () => ({ ...ZERO }));
  private lastHeight: number | null = null;
  private lastMs: number | null = null;
  private pendingHashes = 0;
  private pendingDecrypts = 0;
  private sawProgress = false;
  private flightStep = 0;
  private lastColumnMs: number | null = null;
  private lastActiveMs: number | null = null;
  private heldNetwork = 0;
  /** Counts columns added; unchanged after an idle sample, so the view knows to hold still. */
  advances = 0;

  reset(): void {
    this.history = Array.from({ length: FLOW_WINDOW }, () => ({ ...ZERO }));
    this.lastHeight = null;
    this.lastMs = null;
    this.pendingHashes = 0;
    this.pendingDecrypts = 0;
    this.sawProgress = false;
    this.flightStep = 0;
    this.lastColumnMs = null;
    this.lastActiveMs = null;
    this.heldNetwork = 0;
  }

  /**
   * Re-anchor the height baseline without touching flight or history, e.g. when the first real
   * wallet snapshot replaces the placeholder height 0 of the "Connecting…" grid. The next
   * `ingest` measures movement from here, so the hand-off is not mistaken for progress.
   */
  rebase(scannedHeight: number, nowMs: number): void {
    this.lastHeight = scannedHeight;
    this.lastMs = nowMs;
  }

  /** True while the grid shows the startup scan instead of measured rates. */
  get inStartupFlight(): boolean {
    return !this.sawProgress;
  }

  snapshot(flight: number | null = null): FlowGrid {
    return gridFromHistory(this.history, flight);
  }

  /** Raw rates (bytes, outputs and hashes per second) averaged over the last [PEAK_HOLD] seconds. */
  recentRates(): Readonly<Record<FlowRowName, number>> {
    const recent = this.history.slice(-PEAK_HOLD);
    const avg = { ...ZERO };
    for (const r of recent) for (const k of FLOW_ROWS) avg[k] += r[k] / recent.length;
    return avg;
  }

  /**
   * One `[network, work]` pair per second of history, oldest first, each scaled
   * 0..1 against its own peak over the window. Work is decryption, Merkle
   * hashing and UnifOMR combined.
   */
  columns(): Array<[number, number]> {
    const work = this.history.map((r) => r.decrypt + r.tree + r.omr);
    const netPeak = Math.max(...this.history.map((r) => r.network), 1e-9);
    const workPeak = Math.max(...work, 1e-9);
    return this.history.map((r, i) => [
      Math.min(1, r.network / netPeak),
      Math.min(1, work[i] / workPeak),
    ]);
  }

  private nextFlight(): FlowGrid {
    const position = this.flightStep % FLOW_DOTS;
    this.flightStep += 1;
    return this.snapshot(position);
  }

  /** Called every [FLOW_COLUMN_MS] with the wallet's scanned height. */
  ingest(
    scannedHeight: number,
    unifomr: boolean,
    statusMessage: string,
    nowMs: number,
    startupFlight = false,
  ): FlowGrid {
    const previousHeight = this.lastHeight;
    const previousMs = this.lastMs;
    if (previousHeight === null || previousMs === null) {
      this.lastHeight = scannedHeight;
      this.lastMs = nowMs;
      return startupFlight ? this.nextFlight() : this.snapshot();
    }
    const blocks = Math.max(0, scannedHeight - previousHeight);
    if (blocks > 0) this.sawProgress = true;
    if (startupFlight && !this.sawProgress) {
      this.lastHeight = scannedHeight;
      this.lastMs = nowMs;
      return this.nextFlight();
    }
    // Height moved: measure the rate over the time since the last move. Within
    // FLOW_ACTIVE_HOLD_MS of that, keep flowing at the measured rate (sample and hold, as the
    // sync reports in bursts); after it, drain any work backlog, then pause.
    const holding = this.lastActiveMs !== null && nowMs - this.lastActiveMs <= FLOW_ACTIVE_HOLD_MS;
    const draining = this.pendingHashes >= 1 || this.pendingDecrypts >= 1;
    if (blocks === 0 && !holding && !draining) return this.snapshot();
    if (blocks > 0) {
      this.heldNetwork =
        (blocks * ESTIMATED_COMPACT_BLOCK_BYTES) / Math.max(0.05, (nowMs - previousMs) / 1000);
      this.lastHeight = scannedHeight;
      this.lastMs = nowMs;
      this.lastActiveMs = nowMs;
      // Work rows drain a backlog, so they trail the download and settle after it.
      this.pendingHashes += blocks * PEDERSEN_HASHES_PER_BLOCK;
      this.pendingDecrypts += blocks * OUTPUTS_PER_BLOCK;
    }
    const network = blocks > 0 || holding ? this.heldNetwork : 0;
    const dt = Math.max(0.05, (nowMs - (this.lastColumnMs ?? previousMs)) / 1000);
    this.lastColumnMs = nowMs;
    const drainFrac = Math.min(0.45, dt / 0.9);
    const hashes = this.pendingHashes * drainFrac;
    const decrypts = this.pendingDecrypts * Math.min(0.6, dt / 0.7);
    this.pendingHashes -= hashes;
    this.pendingDecrypts -= decrypts;
    const omrWeight = flowOmrWeight(unifomr, statusMessage);

    this.history.shift();
    this.history.push({
      network,
      // UnifOMR only trial-decrypts the heights its clues match.
      decrypt: (decrypts / dt) * (1 - omrWeight * 0.6),
      tree: hashes / dt,
      omr: (hashes / dt) * omrWeight,
    });
    this.advances += 1;
    return this.snapshot();
  }
}
