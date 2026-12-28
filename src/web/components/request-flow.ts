import { LitElement, html, css } from "lit";
import { customElement, state } from "lit/decorators.js";
import QRCode from "qrcode";
import { api, formatInvokeError } from "../lib/api";
import {
  buildPaymentUri,
  MAX_PAYMENT_MEMO_BYTES,
  truncateUtf8Bytes,
  utf8ByteLength,
} from "../lib/payment-uri";
import { isValidDrkAmount } from "../lib/amount";
import { t } from "../i18n";

@customElement("request-flow")
export class RequestFlow extends LitElement {
  @state() private address = "";
  @state() private amount = "";
  @state() private memo = "";
  @state() private qr = "";
  @state() private copied = false;
  @state() private error = "";
  @state() private localeTick = 0;

  private onLocale = () => {
    this.localeTick++;
  };

  static styles = css`
    label {
      display: block;
      margin-top: 12px;
      color: var(--color-text-muted);
      font-size: var(--font-size-sm);
    }
    input,
    textarea {
      width: 100%;
      margin-top: 4px;
      padding: 10px 12px;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
      background: var(--color-charcoal-deep);
      color: var(--color-text-header);
      font-family: inherit;
    }
    input:focus,
    textarea:focus {
      border-image: var(--frame-accent);
    }
    img {
      width: 180px;
      height: 180px;
      margin: 16px 0;
      background: #fff;
      padding: 8px;
      border-radius: 8px;
    }
    .invoice {
      word-break: break-all;
      font-size: var(--font-size-sm);
      color: var(--color-accent-muted);
    }
    button {
      background: var(--fill-accent);
      color: var(--color-on-accent);
      border: var(--frame-border);
      border-image: var(--frame-accent);
      border-radius: var(--border-radius-md);
      padding: 10px 16px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      margin-top: 12px;
    }
    button:disabled {
      opacity: 0.6;
      cursor: default;
    }
    .err {
      color: var(--color-dangerous);
    }
  `;

  override async connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
    try {
      this.address = await api.walletAddress();
      await this.refreshQr();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  override disconnectedCallback() {
    window.removeEventListener("nh-locale-changed", this.onLocale);
    super.disconnectedCallback();
  }

  private invoice(): string {
    return buildPaymentUri(this.address, this.amount, this.memo);
  }

  private qrSeq = 0;

  private async refreshQr() {
    const seq = ++this.qrSeq;
    if (!this.address) return;
    if (this.amount.trim() && !isValidDrkAmount(this.amount.trim())) {
      this.error = t("send.invalid_amount");
      this.qr = "";
      return;
    }
    const uri = this.invoice();
    this.error = "";
    try {
      const dataUrl = await QRCode.toDataURL(uri, { margin: 1, width: 180 });
      if (seq !== this.qrSeq) return;
      this.qr = dataUrl;
    } catch (e: unknown) {
      if (seq !== this.qrSeq) return;
      this.qr = "";
      this.error = formatInvokeError(e);
    }
  }

  private async onAmount(e: Event) {
    this.amount = (e.target as HTMLInputElement).value;
    await this.refreshQr();
  }

  private async onMemo(e: Event) {
    this.memo = truncateUtf8Bytes((e.target as HTMLTextAreaElement).value);
    await this.refreshQr();
  }

  private async copy() {
    try {
      await navigator.clipboard.writeText(this.invoice());
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      return;
    }
    this.copied = true;
    setTimeout(() => {
      this.copied = false;
    }, 2000);
  }

  override render() {
    void this.localeTick;
    return html`
      <p>${t("request.subtitle")}</p>
      <label>${t("wallet.amount")}</label>
      <input .value=${this.amount} placeholder="0.0" @input=${this.onAmount} />
      <label>
        ${t("request.memo_label", {
          used: utf8ByteLength(this.memo),
          max: MAX_PAYMENT_MEMO_BYTES,
        })}
      </label>
      <textarea rows="2" .value=${this.memo} @input=${this.onMemo}></textarea>
      ${this.qr ? html`<img alt=${t("request.qr_alt")} src=${this.qr} />` : null}
      ${this.qr ? html`<p class="invoice">${this.invoice()}</p>` : null}
      <button ?disabled=${!this.qr} @click=${this.copy}>
        ${this.copied ? t("common.copied") : t("request.copy_invoice")}
      </button>
      ${this.error ? html`<p class="err">${this.error}</p>` : null}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "request-flow": RequestFlow;
  }
}
