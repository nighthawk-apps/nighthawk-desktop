import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { FlowStreamColumn, FlowStreamSampler } from "../lib/flow-sync-stream.ts";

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

  private sampler = new FlowStreamSampler();
  private columns: FlowStreamColumn[] = this.sampler.snapshot();
  private timer: number | null = null;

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

  connectedCallback(): void {
    super.connectedCallback();
    this.syncTimer();
  }

  disconnectedCallback(): void {
    this.stopTimer();
    super.disconnectedCallback();
  }

  protected updated(): void {
    this.syncTimer();
    this.draw();
  }

  private syncTimer(): void {
    if (this.active && this.timer === null) {
      this.sample();
      this.timer = window.setInterval(() => this.sample(), 200);
    } else if (!this.active && this.timer !== null) {
      this.stopTimer();
      this.sampler.reset();
      this.columns = this.sampler.snapshot();
      this.draw();
    }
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

  private color(name: string, fallback: string): string {
    const value = getComputedStyle(this).getPropertyValue(name).trim();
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
    const download = this.color("--color-flow-download", this.color("--color-accent", "#5ce1ff"));
    const decrypt = this.color("--color-flow-decrypt", this.color("--color-accent-muted", "#c94bb8"));
    const omr = this.color("--color-flow-omr", "#ffd6f6");
    const axis = this.color("--color-text-muted", "#8f98a3");

    this.columns.forEach((column, index) => {
      const x = (index + 0.5) * pitchX;
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = axis;
      ctx.beginPath();
      ctx.arc(x, midY, 1.1, 0, Math.PI * 2);
      ctx.fill();
      this.paint(ctx, x, midY, rows, pitchY, radius, true, column.download, 0, download);
      this.paint(ctx, x, midY, rows, pitchY, radius, false, column.pedersen, 0, decrypt);
      this.paint(ctx, x, midY, rows, pitchY, radius, false, column.unifomr, column.pedersen, omr);
    });
    ctx.globalAlpha = 1;
  }

  private paint(
    ctx: CanvasRenderingContext2D,
    x: number,
    midY: number,
    rows: number,
    pitchY: number,
    radius: number,
    upward: boolean,
    fraction: number,
    rowOffset: number,
    color: string,
  ): void {
    const start = Math.floor(rowOffset * rows);
    const end = Math.min(rows, start + Math.round(fraction * rows));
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
    return html`<canvas aria-label="Sync stream. Download above the axis, Pedersen decrypt below."></canvas>`;
  }
}
