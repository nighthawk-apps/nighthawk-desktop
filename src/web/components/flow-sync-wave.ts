import { LitElement, html, css, unsafeCSS, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { t } from "../i18n";
import {
  FLOW_DOTS,
  FLOW_COLUMN_MS,
  FLOW_WINDOW_SECONDS,
  FlowStreamSampler,
  type FlowGrid,
} from "../lib/flow-sync-stream";

/** Timeline look, after the `flow` terminal monitor. */
const SIDE_PADDING = 12;
const HEADER_H = 16;
const FOOTER_H = 14;
const DOT_ROWS = 4;
/** Column pitch range; the window spreads across the full width within it. */
const MIN_PITCH = 5;
const MAX_PITCH = 12;
const MIDLINE_GAP = 8;
const EMPTY_ALPHA = 0.22;
const OLD_ALPHA = 0.78;
const SCAN_ALPHA = 0.55;
const SCAN_TAIL = 4;
const SCAN_COLUMNS_PER_SECOND = 14;
const LABEL_ALPHA = 0.6;

/** Series colors with fallbacks for unthemed hosts: network above, work below. */
const UP_COLOR: [string, string] = ["--color-flow-network", "#5ce1ff"];
const DOWN_COLOR: [string, string] = ["--color-flow-decrypt", "#c94bb8"];

/** One cell of the timeline: a dot, or in a drawn theme a short dab with a slight tilt of its own. */
function traceCell(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, seed: number | null) {
  ctx.beginPath();
  if (seed === null) {
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    return;
  }
  const noise = (Math.imul(seed ^ (seed >>> 5), 0x9e3779b1) >>> 24) / 255 - 0.5;
  ctx.ellipse(x, y, radius * 1.55, radius * 0.78, -0.12 + noise * 0.3, 0, Math.PI * 2);
}

/** `2 KB/s`-style rate. */
export function formatRate(bytesPerSecond: number): string {
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bytesPerSecond >= 1024) return `${Math.round(bytesPerSecond / 1024)} KB/s`;
  return `${Math.round(bytesPerSecond)} B/s`;
}

/**
 * Sync activity as a scrolling timeline in the active Nighthawk theme, styled
 * after the `flow` network monitor: one dot column per second, oldest (-60s) on
 * the left and now on the right. Network download grows up from a dashed
 * midline; sync work (trial decryption, Merkle hashing and UnifOMR) grows down
 * from it. Each half is scaled to its own peak over the window. Columns glide
 * left between samples and the newest column is brightest.
 *
 * With `startupFlight` (default) a tinted scan sweeps the midline from the first
 * frame until `scannedHeight` actually moves (see `FlowStreamSampler`); it is
 * never filled, so it cannot be mistaken for work. `showRates` draws the header
 * rates; chat turns it off because its progress is not bytes.
 *
 * `--flow-shape: dab` (the chalk and pencil themes) draws short dabs in place of dots.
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
  @property({ type: Boolean }) showRates = true;
  @property({ type: String }) ariaLabel = t("flow.description");

  private sampler = new FlowStreamSampler();
  private grid: FlowGrid = this.sampler.snapshot();
  /** `performance.now()` of the last sample, for the glide between samples. */
  private sampleMs = 0;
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
      box-sizing: border-box;
      padding: 0 ${unsafeCSS(SIDE_PADDING)}px;
    }
    canvas {
      display: block;
      width: 100%;
      height: 92px;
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
    const now = performance.now();
    const before = this.sampler.advances;
    this.grid = this.sampler.ingest(
      this.scannedHeight,
      this.unifomr,
      this.statusMessage,
      now,
      this.startupFlight,
    );
    if (this.sampler.advances !== before) this.sampleMs = now;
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
      const step = Math.floor(now / FLOW_COLUMN_MS);
      if (step !== this.lastStep) {
        this.lastStep = step;
        const before = this.sampler.advances;
        this.grid = this.sampler.ingest(
          this.scannedHeight,
          this.unifomr,
          this.statusMessage,
          now,
          this.startupFlight,
        );
        // Glide only when a column was added; an idle sample leaves the timeline still.
        if (this.sampler.advances !== before) this.sampleMs = now;
      }
    }

    const cs = getComputedStyle(this);
    const up = this.colorFrom(cs, ...UP_COLOR);
    const down = this.colorFrom(cs, ...DOWN_COLOR);
    const dabs = cs.getPropertyValue("--flow-shape").trim() === "dab";
    const mono = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

    // Header rates: network left, sync work right.
    const top = this.showRates ? HEADER_H : 0;
    if (this.showRates) {
      const latest = this.sampler.recentRates();
      ctx.font = `600 11px ${mono}`;
      ctx.textBaseline = "middle";
      ctx.globalAlpha = 1;
      ctx.fillStyle = up;
      ctx.textAlign = "left";
      ctx.fillText(`↓ ${formatRate(latest.network)}`, 0, HEADER_H / 2);
      ctx.fillStyle = down;
      ctx.textAlign = "right";
      ctx.fillText(t("flow.notes_rate", { rate: Math.round(latest.decrypt) }), w, HEADER_H / 2);
    }

    // Graph between the header and the -60s / now labels.
    const gh = h - top - FOOTER_H;
    const midY = top + gh / 2;
    const rowPitch = (gh - MIDLINE_GAP) / (2 * DOT_ROWS);
    const all = this.sampler.columns();
    const pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, w / all.length));
    const radius = Math.min(pitch, rowPitch) * 0.32;
    const count = Math.min(all.length, Math.max(1, Math.floor(w / pitch)));
    const shown = all.slice(all.length - count);
    const seconds = now / 1000;
    // Glide one column left after each active sample, then hold until the next one.
    const since =
      reduceMotion || !this.sampleMs ? 0 : Math.min(1, Math.max(0, (now - this.sampleMs) / FLOW_COLUMN_MS));
    const rightX = w - pitch / 2;
    const flight = this.grid.flight;
    const scanHead =
      flight === null
        ? null
        : reduceMotion
          ? Math.floor((flight * count) / FLOW_DOTS)
          : Math.floor(seconds * SCAN_COLUMNS_PER_SECOND) % count;

    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = up;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();
    ctx.setLineDash([]);

    shown.forEach(([net, work], i) => {
      const age = shown.length - 1 - i;
      const x = rightX - (age + since) * pitch;
      if (x < -pitch / 2) return;
      const newest = age === 0;
      const upDots = Math.ceil(net * DOT_ROWS - 1e-4);
      const downDots = Math.ceil(work * DOT_ROWS - 1e-4);
      let scanned = 0;
      if (scanHead !== null) {
        const behind = (scanHead - (count - 1 - age) + count) % count;
        if (behind < SCAN_TAIL) scanned = SCAN_ALPHA * (1 - behind / SCAN_TAIL);
      }
      for (let r = 0; r < DOT_ROWS; r++) {
        const dy = MIDLINE_GAP / 2 + rowPitch * (r + 0.5);
        const halves: Array<[string, boolean, number]> = [
          [up, r < upDots && flight === null, midY - dy],
          [down, r < downDots && flight === null, midY + dy],
        ];
        for (const [color, filled, y] of halves) {
          // The tilt belongs to the column, so a dab keeps its shape while it glides left.
          const seed = dabs ? (this.sampler.advances - age) * 16 + r * 2 + (y > midY ? 1 : 0) : null;
          traceCell(ctx, x, y, filled && newest ? radius * 1.15 : radius, seed);
          if (filled) {
            ctx.globalAlpha = newest ? 1 : OLD_ALPHA;
            ctx.fillStyle = color;
            ctx.fill();
          } else if (r === 0 && scanned > 0) {
            ctx.globalAlpha = scanned;
            ctx.fillStyle = color;
            ctx.fill();
          } else if (dabs) {
            ctx.globalAlpha = EMPTY_ALPHA * 0.6;
            ctx.fillStyle = color;
            ctx.fill();
          } else {
            ctx.globalAlpha = EMPTY_ALPHA;
            ctx.lineWidth = 1;
            ctx.strokeStyle = color;
            ctx.stroke();
          }
        }
      }
    });

    // "now" cursor just right of the newest column.
    ctx.globalAlpha = reduceMotion ? 1 : 0.55 + 0.45 * Math.sin((seconds / 1.2) * Math.PI * 2);
    ctx.strokeStyle = up;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w - 1, midY - gh * 0.3);
    ctx.lineTo(w - 1, midY + gh * 0.3);
    ctx.stroke();

    // Time axis.
    ctx.globalAlpha = LABEL_ALPHA;
    ctx.font = `10px ${mono}`;
    ctx.fillStyle = up;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(`-${FLOW_WINDOW_SECONDS}s`, 0, h - FOOTER_H / 2);
    ctx.textAlign = "right";
    ctx.fillText(t("flow.now"), w, h - FOOTER_H / 2);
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
