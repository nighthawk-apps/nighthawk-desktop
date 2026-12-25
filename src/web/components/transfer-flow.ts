import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { t } from "../i18n";
import "./send-flow";
import "./receive-flow";
import "./request-flow";

type TransferTab = "request" | "receive" | "send";

@customElement("transfer-flow")
export class TransferFlow extends LitElement {
  /** The user hid the balance. */
  @property({ type: Boolean }) discreet = false;
  @property({ attribute: false }) initialTab: TransferTab = "receive";
  /** Wallet chrome owns the tabs, so this instance only draws the body. */
  @property({ type: Boolean }) embedded = false;
  @state() private tab: TransferTab = "receive";
  @state() private localeTick = 0;

  private onLocale = () => {
    this.localeTick++;
  };

  override connectedCallback() {
    super.connectedCallback();
    this.tab = this.initialTab;
    window.addEventListener("nh-locale-changed", this.onLocale);
  }

  override disconnectedCallback() {
    window.removeEventListener("nh-locale-changed", this.onLocale);
    super.disconnectedCallback();
  }

  static styles = css`
    :host {
      display: block;
      padding: 16px 20px;
    }
    .tabs {
      display: flex;
      gap: 12px;
      margin-bottom: 16px;
    }
    button {
      flex: 1;
      padding: 12px 14px;
      /* Match chat Channels/Direct selected chip (8px, not pill) */
      border-radius: var(--border-radius-md, 8px);
      border: 1px solid color-mix(in srgb, var(--color-accent) 28%, transparent);
      border-image: var(--frame);
      background: transparent;
      color: var(--color-text-header);
      font-family: inherit;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.02em;
      cursor: pointer;
    }
    button.active {
      background: var(--fill-hatch);
      border-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
      border-image: var(--frame-accent);
      color: var(--color-text-header);
    }
  `;

  updated(changed: Map<string, unknown>) {
    if (changed.has("initialTab") && this.initialTab) {
      this.tab = this.initialTab;
    }
  }

  render() {
    void this.localeTick;
    // Wallet hub order: Send → Receive → Request. Chrome hides this row.
    return html`
      ${this.embedded
        ? null
        : html`<div class="tabs">
        <button
          class=${this.tab === "send" ? "active" : ""}
          @click=${() => (this.tab = "send")}
        >
          ${t("nav.send")}
        </button>
        <button
          class=${this.tab === "receive" ? "active" : ""}
          @click=${() => (this.tab = "receive")}
        >
          ${t("nav.receive")}
        </button>
        <button
          class=${this.tab === "request" ? "active" : ""}
          @click=${() => (this.tab = "request")}
        >
          ${t("nav.request")}
        </button>
      </div>`}
      ${this.tab === "send"
        ? html`<send-flow ?discreet=${this.discreet}></send-flow>`
        : this.tab === "request"
          ? html`<request-flow></request-flow>`
          : html`<receive-flow></receive-flow>`}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "transfer-flow": TransferFlow;
  }
}
