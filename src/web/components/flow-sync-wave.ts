import { LitElement, html, css, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { FlowStreamSampler, type FlowStreamColumn } from "../lib/flow-sync-stream";

/**
 * Flow graph in the active Nighthawk theme. Every dot starts as a light
 * outline. Columns that have stepped left are a solid darker shade of the
 * theme color, at the same size. The newest column is
 * solid, and how many dots are solid follows bytes per second. The strip
 * glides left once a second.
 *
 * With `startupFlight` (default) the strip shows a light stepping fill from the
 * first frame until `scannedHeight` actually moves (see `FlowStreamSampler`).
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
    "Sync graph in the current theme. Light outlines, a tint on columns that have moved left, and a solid fill for the live byte rate.";

  private sampler = new FlowStreamSampler();
  private columns: FlowStreamColumn[] = this.sampler.snapshot();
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
      height: 59px;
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
      this.kickSpin();
      return true;
    }
    if (!this.active) {
      this.stopTimer();
      this.sampler.reset();
      this.columns = this.sampler.snapshot();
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
    this.columns = this.sampler.ingest(
      this.scannedHeight,
      this.unifomr,
      this.statusMessage,
      performance.now(),
      this.startupFlight,
    );
    this.draw();
  }

  private deepen(color: string, amount = 0.55): string {
    const rgb = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
    let r = 0;
    let g = 0;
    let b = 0;
    if (rgb) {
      r = Number(rgb[1]);
      g = Number(rgb[2]);
      b = Number(rgb[3]);
    } else if (color.startsWith("#") && color.length >= 7) {
      r = Number.parseInt(color.slice(1, 3), 16);
      g = Number.parseInt(color.slice(3, 5), 16);
      b = Number.parseInt(color.slice(5, 7), 16);
    }
    const scale = 1 - amount;
    return `rgb(${Math.round(r * scale)}, ${Math.round(g * scale)}, ${Math.round(b * scale)})`;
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
    const dotCols = 2;
    const dotRows = 8;
    const halfRows = 4;
    const levels = 8;
    const inset = 2;
    const pitchX = w / Math.max(1, this.columns.length);
    const cellW = Math.max(8, pitchX - 2);
    const cellH = h - inset * 2;
    const radius = Math.min(1.6, cellW * 0.14, (cellH / dotRows) * 0.32);
    const reduceMotion = this.prefersReducedMotion();
    if (this.active && !reduceMotion) {
      const step = Math.floor(now / 1000);
      if (step !== this.lastStep) {
        this.lastStep = step;
        this.columns = this.sampler.ingest(
          this.scannedHeight,
          this.unifomr,
          this.statusMessage,
          now,
          this.startupFlight,
        );
      }
    }
    const frac = reduceMotion ? 0 : (now % 1000) / 1000;
    const liveIndex = this.columns.length - 1;
    const cs = getComputedStyle(this);
    const download = this.colorFrom(
      cs,
      "--color-flow-download",
      this.colorFrom(cs, "--color-accent", "#5ce1ff"),
    );
    const decrypt = this.colorFrom(
      cs,
      "--color-flow-decrypt",
      this.colorFrom(cs, "--color-accent-muted", "#c94bb8"),
    );
    const omr = this.colorFrom(cs, "--color-flow-omr", "#ffd6f6");

    this.columns.forEach((column, index) => {
      const x = (index + 0.5 - frac) * pitchX;
      if (x < -cellW || x > w + cellW) return;
      const downloadFilled = Math.round(column.download * levels);
      const work = Math.min(1, column.pedersen + column.unifomr);
      const workFilled = Math.round(work * levels);
      const workColor = column.unifomr > column.pedersen ? omr : decrypt;
      const live = index === liveIndex;
      for (let row = 0; row < dotRows; row++) {
        for (let col = 0; col < dotCols; col++) {
          const downloadHalf = row < halfRows;
          const localRow = row % halfRows;
          const outward = downloadHalf ? halfRows - 1 - localRow : localRow;
          const level = outward * 2 + col;
          const filledCount = downloadHalf ? downloadFilled : workFilled;
          const color = downloadHalf ? download : workColor;
          const cx = x + cellW * (col === 0 ? -0.18 : 0.18);
          const cy = inset + (cellH * (row + 0.5)) / dotRows;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.lineWidth = 1;
          ctx.strokeStyle = color;
          ctx.fillStyle = color;
          if (level < filledCount) {
            ctx.globalAlpha = 1;
            ctx.fillStyle = live ? color : this.deepen(color);
            ctx.fill();
          } else {
            ctx.globalAlpha = 0.28;
            ctx.stroke();
          }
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
