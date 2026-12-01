import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { FlowStreamSampler, type FlowStreamColumn } from "../lib/flow-sync-stream";

/**
 * Dotted sync stream matching Flow v0.3.5: download dots above the axis,
 * Pedersen decrypt below, and an UnifOMR share of the lower half when that
 * path is on. Colors follow the active Nighthawk theme.
 */
@customElement("flow-sync-wave")
export class FlowSyncWave extends LitElement {
  @property({ type: Boolean }) active = false;
  @property({ type: Number }) scannedHeight = 0;
  @property({ type: Boolean }) unifomr = false;
  @property({ type: String }) statusMessage = "";
  @property({ type: String }) ariaLabel =
    "Sync stream. Download above the axis, Pedersen decrypt below.";

  private sampler = new FlowStreamSampler();
  private columns: FlowStreamColumn[] = this.sampler.snapshot();
  private timer: number | null = null;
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
      height: 56px;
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

  private draw(): void {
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
    const midY = h * 0.5;
    const rows = 5;
    const pitchX = w / this.columns.length;
    const pitchY = Math.max(3, (h * 0.5 - 4) / rows);
    const radius = Math.min(2.1, pitchX * 0.22);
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
    const axis = this.colorFrom(cs, "--color-text-muted", "#8f98a3");

    this.columns.forEach((column, index) => {
      const x = (index + 0.5) * pitchX;
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = axis;
      ctx.beginPath();
      ctx.arc(x, midY, 1.1, 0, Math.PI * 2);
      ctx.fill();
      this.paintRows(ctx, x, midY, rows, pitchY, radius, true, 0, Math.round(column.download * rows), download);
      const pedersenRows = Math.round(column.pedersen * rows);
      const omrRows = Math.round(column.unifomr * rows);
      this.paintRows(ctx, x, midY, rows, pitchY, radius, false, 0, pedersenRows, decrypt);
      this.paintRows(ctx, x, midY, rows, pitchY, radius, false, pedersenRows, pedersenRows + omrRows, omr);
    });
    ctx.globalAlpha = 1;
  }

  private paintRows(
    ctx: CanvasRenderingContext2D,
    x: number,
    midY: number,
    rows: number,
    pitchY: number,
    radius: number,
    upward: boolean,
    startRow: number,
    endRow: number,
    color: string,
  ): void {
    const start = Math.max(0, startRow);
    const end = Math.min(rows, endRow);
    if (end <= start) return;
    ctx.fillStyle = color;
    for (let row = start; row < end; row++) {
      const distance = row + 1;
      const y = upward ? midY - distance * pitchY : midY + distance * pitchY;
      ctx.globalAlpha = 0.38 + 0.62 * (distance / rows);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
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
