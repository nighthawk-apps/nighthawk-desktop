import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { FlowStreamSampler, type FlowStreamColumn } from "../lib/flow-sync-stream";

/**
 * Flow graph mode, after the v0.3.5 braille cell. Dots only, no enclosure.
 * Each sample is sixteen circles, two across and eight down. The top eight
 * follow download bytes per second and the bottom eight follow decrypt or
 * catch-up. A lead dot travels anticlockwise around each group and speeds up
 * when that side's packets are fast.
 */
@customElement("flow-sync-wave")
export class FlowSyncWave extends LitElement {
  @property({ type: Boolean }) active = false;
  @property({ type: Number }) scannedHeight = 0;
  @property({ type: Boolean }) unifomr = false;
  @property({ type: String }) statusMessage = "";
  @property({ type: String }) ariaLabel =
    "Sync graph. Sixteen dots, eight of each color, flowing right to left.";

  private sampler = new FlowStreamSampler();
  private columns: FlowStreamColumn[] = this.sampler.snapshot();
  private timer: number | null = null;
  private raf = 0;
  private static readonly ring = [0, 1, 3, 5, 7, 6, 4, 2];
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

  protected updated(): void {
    const drew = this.syncTimer();
    if (!drew) {
      this.draw();
    }
  }

  private syncTimer(): boolean {
    const shouldTick = this.active && this.isVisible() && !this.prefersReducedMotion();
    if (shouldTick && this.timer === null) {
      this.sample();
      this.timer = window.setInterval(() => this.sample(), 200);
      this.kickSpin();
      return true;
    }
    if (!shouldTick && this.timer !== null) {
      this.stopTimer();
    }
    if (!this.active) {
      this.sampler.reset();
      this.columns = this.sampler.snapshot();
      this.draw();
      return true;
    }
    if (this.prefersReducedMotion()) {
      this.sample();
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
    const dotCols = 2;
    const dotRows = 8;
    const halfRows = 4;
    const levels = 8;
    const inset = 2;
    const pitchX = w / Math.max(1, this.columns.length);
    const cellW = Math.max(8, pitchX - 2);
    const cellH = h - inset * 2;
    const radius = Math.min(1.6, cellW * 0.14, (cellH / dotRows) * 0.32);
    const nowSec = now / 1000;
    const reduceMotion = this.prefersReducedMotion();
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
      const x = (index + 0.5) * pitchX;
      const left = x - cellW / 2;
      const downloadFilled = Math.round(column.download * levels);
      const work = Math.min(1, column.pedersen + column.unifomr);
      const workFilled = Math.round(work * levels);
      const workColor = column.unifomr > column.pedersen ? omr : decrypt;
      for (let row = 0; row < dotRows; row++) {
        for (let col = 0; col < dotCols; col++) {
          const downloadHalf = row < halfRows;
          const level = (row % halfRows) * 2 + col;
          const filledCount = downloadHalf ? downloadFilled : workFilled;
          const color = downloadHalf ? download : workColor;
          const weight = downloadHalf ? column.download : work;
          const ringPos = FlowSyncWave.ring.indexOf(level);
          const lead = reduceMotion ? 0 : Math.floor(nowSec * (0.7 + weight * 9)) % levels;
          const behind = (lead - ringPos + levels) % levels;
          const filled = behind < filledCount;
          const isLead = ringPos === lead;
          const dotRadius = isLead ? radius * 1.55 : radius;
          const cx = left + cellW * (col === 0 ? 0.32 : 0.68);
          const cy = inset + (cellH * (row + 0.5)) / dotRows;
          ctx.beginPath();
          ctx.arc(cx, cy, dotRadius, 0, Math.PI * 2);
          ctx.globalAlpha = filled || isLead ? 1 : 0.55;
          ctx.strokeStyle = color;
          ctx.fillStyle = color;
          ctx.lineWidth = 1;
          if (filled || isLead) ctx.fill();
          else ctx.stroke();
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
