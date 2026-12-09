import { LitElement, html, css, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  FLOW_DOTS,
  FLOW_ROWS,
  FlowStreamSampler,
  type FlowGrid,
  type FlowRowName,
} from "../lib/flow-sync-stream";

/** Alpha of an empty dot's outline, a held-peak dot and the startup scan. */
const EMPTY_ALPHA = 0.28;
const PEAK_ALPHA = 0.38;
const SCAN_ALPHA = 0.6;
/** Seconds for a displayed level to cover ~63% of the way to its target. */
const EASE_SECONDS = 0.25;
/** Period of the leading dot's breath. */
const BREATH_SECONDS = 1.6;

/** Row color variables, one per sync stage, with fallbacks for unthemed hosts. */
const ROW_COLORS: Record<FlowRowName, [string, string]> = {
  network: ["--color-flow-network", "#5ce1ff"],
  decrypt: ["--color-flow-decrypt", "#c94bb8"],
  tree: ["--color-flow-tree", "#39d98a"],
  omr: ["--color-flow-omr", "#ffd37a"],
};

/**
 * Sync flow grid in the active Nighthawk theme: four rows (network, decrypt,
 * tree, UnifOMR) of eight dots, each row in its theme color. A dot is empty (a
 * light outline), tinted (the row's held peak) or filled (its current rate).
 * Levels ease between the once-a-second samples, the next dot fades in as a
 * row climbs, and the leading filled dot breathes.
 *
 * With `startupFlight` (default) a tinted scan sweeps the rows from the first
 * frame until `scannedHeight` actually moves (see `FlowStreamSampler`); it is
 * never filled, so it cannot be mistaken for work.
 */
@customElement("flow-sync-wave")
export class FlowSyncWave extends LitElement {
  @property({ type: Boolean }) active = false;
  @property({ type: Number }) scannedHeight = 0;
  @property({ type: Boolean }) unifomr = false;
  @property({ type: String }) statusMessage = "";
  @property({ type: Boolean }) startupFlight = true;
  /**
   * False while `scannedHeight` is only a placeholder (no wallet snapshot yet). Flipping to true
   * re-anchors the sampler at the real height so one mounted strip carries flight across the hand-off.
   */
  @property({ type: Boolean }) heightKnown = true;
  @property({ type: String }) ariaLabel =
    "Sync activity: four rows for network, decryption, Merkle tree and UnifOMR work. Filled dots show the current rate, tinted dots the recent peak.";

  private sampler = new FlowStreamSampler();
  private grid: FlowGrid = this.sampler.snapshot();
  /** Eased levels and peaks actually drawn, per row. */
  private shown: Record<FlowRowName, { level: number; peak: number }> = {
    network: { level: 0, peak: 0 },
    decrypt: { level: 0, peak: 0 },
    tree: { level: 0, peak: 0 },
    omr: { level: 0, peak: 0 },
  };
  private lastFrameMs = 0;
  private timer: number | null = null;
  private raf = 0;
  private lastStep = -1;
  private resizeObserver: ResizeObserver | null = null;
  private reducedMotionQuery: MediaQueryList | null = null;

  static styles = css`
    :host {
      display: block;
      width: 100%;
      margin: 8px 0 4px;
    }
    canvas {
      display: block;
      width: 100%;
      height: 64px;
    }
  `;

  private onVisibilityChange = (): void => {
    this.syncTimer();
  };

  private onReducedMotionChange = (): void => {
    this.syncTimer();
  };

  private prefersReducedMotion(): boolean {
    return this.reducedMotionQuery?.matches ?? false;
  }

  private isVisible(): boolean {
    return typeof document === "undefined" || !document.hidden;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedMotionQuery.addEventListener?.("change", this.onReducedMotionChange);
    }
  }

  firstUpdated(): void {
    const canvas = this.renderRoot.querySelector("canvas");
    if (canvas && typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.draw());
      this.resizeObserver.observe(canvas);
    }
    this.syncTimer();
    this.draw();
  }

  disconnectedCallback(): void {
    this.stopTimer();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.reducedMotionQuery?.removeEventListener?.("change", this.onReducedMotionChange);
    this.reducedMotionQuery = null;
    super.disconnectedCallback();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("heightKnown") && changed.get("heightKnown") === false && this.heightKnown) {
      this.sampler.rebase(this.scannedHeight, performance.now());
    }
  }

  protected updated(): void {
    const drew = this.syncTimer();
    if (!drew) {
      this.draw();
    }
  }

  private syncTimer(): boolean {
    const shouldTick = this.active && this.isVisible() && !this.prefersReducedMotion();
    if (shouldTick && this.raf === 0) {
      // Reduced motion turned off: drop its 1 Hz sampler so frames don't ingest twice.
      if (this.timer !== null) {
        window.clearInterval(this.timer);
        this.timer = null;
      }
      this.kickSpin();
      return true;
    }
    if (!this.active) {
      this.stopTimer();
      this.sampler.reset();
      this.grid = this.sampler.snapshot();
      this.lastStep = -1;
      this.draw();
      return true;
    }
    if (this.prefersReducedMotion() && this.timer === null) {
      this.sample();
      this.timer = window.setInterval(() => this.sample(), 1000);
      return true;
    }
    return false;
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.stopSpin();
  }

  private kickSpin(): void {
    if (this.raf !== 0 || this.prefersReducedMotion()) return;
    const step = (t: number) => {
      this.draw(t);
      if (this.active && this.isVisible() && !this.prefersReducedMotion()) {
        this.raf = requestAnimationFrame(step);
      } else {
        this.raf = 0;
      }
    };
    this.raf = requestAnimationFrame(step);
  }

  private stopSpin(): void {
    if (this.raf !== 0) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private sample(): void {
    this.grid = this.sampler.ingest(
      this.scannedHeight,
      this.unifomr,
      this.statusMessage,
      performance.now(),
      this.startupFlight,
    );
    this.draw();
  }

  private colorFrom(cs: CSSStyleDeclaration, name: string, fallback: string): string {
    const value = cs.getPropertyValue(name).trim();
    return value || fallback;
  }

  private draw(now = performance.now()): void {
    const canvas = this.renderRoot.querySelector("canvas");
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width;
    const h = rect.height;
    ctx.clearRect(0, 0, w, h);

    const reduceMotion = this.prefersReducedMotion();
    if (this.active && !reduceMotion) {
      const step = Math.floor(now / 1000);
      if (step !== this.lastStep) {
        this.lastStep = step;
        this.grid = this.sampler.ingest(
          this.scannedHeight,
          this.unifomr,
          this.statusMessage,
          now,
          this.startupFlight,
        );
      }
    }
    const dt = this.lastFrameMs ? Math.min(0.25, (now - this.lastFrameMs) / 1000) : 1;
    this.lastFrameMs = now;
    const ease = reduceMotion ? 1 : 1 - Math.exp(-dt / EASE_SECONDS);

    // Grid geometry: eight columns, four rows, centred, dots up to 18px apart.
    const rows = FLOW_ROWS.length;
    const pitchY = h / rows;
    const pitchX = Math.min(18, w / FLOW_DOTS, pitchY * 1.35);
    const x0 = (w - pitchX * FLOW_DOTS) / 2 + pitchX / 2;
    const radius = Math.max(1.5, Math.min(pitchX, pitchY) * 0.3);
    const cs = getComputedStyle(this);
    const flight = this.grid.flight;

    FLOW_ROWS.forEach((name, row) => {
      const [variable, fallback] = ROW_COLORS[name];
      const color = this.colorFrom(cs, variable, fallback);
      const target = this.grid.rows[name];
      const shown = this.shown[name];
      shown.level += (target.level - shown.level) * ease;
      shown.peak += (Math.max(target.peak, target.level) - shown.peak) * ease;
      const filled = shown.level * FLOW_DOTS;
      const full = Math.floor(filled + 1e-6);
      const growing = filled - full;
      const peakDots = Math.round(shown.peak * FLOW_DOTS);
      const cy = pitchY * (row + 0.5);
      for (let dot = 0; dot < FLOW_DOTS; dot++) {
        const cx = x0 + dot * pitchX;
        let r = radius;
        let mode: "filled" | "tinted" | "empty" = "empty";
        let alpha = EMPTY_ALPHA;
        if (flight !== null) {
          // Startup scan: a tinted head and a fainter tail, offset per row.
          const head = (flight + row * 2) % FLOW_DOTS;
          const tail = (head + FLOW_DOTS - 1) % FLOW_DOTS;
          if (dot === head) [mode, alpha] = ["tinted", SCAN_ALPHA];
          else if (dot === tail) [mode, alpha] = ["tinted", SCAN_ALPHA / 2];
        } else if (dot < full) {
          mode = "filled";
          alpha = 1;
          if (dot === full - 1 && !reduceMotion) {
            r *= 1 + 0.12 * Math.sin((now / 1000 / BREATH_SECONDS + row / 4) * Math.PI * 2);
          }
        } else if (dot === full && growing > 0.05) {
          [mode, alpha] = ["tinted", PEAK_ALPHA + (1 - PEAK_ALPHA) * growing * 0.6];
        } else if (dot < peakDots) {
          [mode, alpha] = ["tinted", PEAK_ALPHA];
        }
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.globalAlpha = alpha;
        if (mode === "empty") {
          ctx.lineWidth = 1;
          ctx.strokeStyle = color;
          ctx.stroke();
        } else {
          ctx.fillStyle = color;
          ctx.fill();
        }
      }
    });
    ctx.globalAlpha = 1;
  }

  render() {
    return html`<canvas role="img" aria-label=${this.ariaLabel}></canvas>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "flow-sync-wave": FlowSyncWave;
  }
}
