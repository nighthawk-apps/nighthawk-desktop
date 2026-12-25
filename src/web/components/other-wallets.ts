import { LitElement, html, css } from "lit";
import { customElement, state } from "lit/decorators.js";
import { api, formatInvokeError, type WalletProfile } from "../lib/api";
import { t } from "../i18n";

/**
 * The way back to another wallet of this install, on the screens without the main
 * window: a new wallet that is not set up yet, and a wallet that does not open.
 */
@customElement("other-wallets")
export class OtherWallets extends LitElement {
  @state() private others: WalletProfile[] = [];
  @state() private error = "";
  @state() private busy = false;

  static styles = css`
    :host {
      display: block;
    }
    button {
      display: block;
      width: 100%;
      margin-top: 10px;
      padding: 12px 14px;
      font-family: inherit;
      font-size: var(--font-size-md);
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
      background: var(--color-secondary-fill);
      color: var(--color-text-header);
      cursor: pointer;
      overflow-wrap: anywhere;
    }
    button:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    .err {
      color: var(--color-dangerous);
      font-size: var(--font-size-sm);
    }
  `;

  override async connectedCallback() {
    super.connectedCallback();
    try {
      const { activeId, wallets } = await api.walletsList();
      this.others = wallets.filter((w) => w.id !== activeId);
    } catch {
      /* The screen around this one works without the list. */
    }
  }

  private async open(id: string) {
    this.busy = true;
    this.error = "";
    try {
      await api.walletsSwitch(id);
      location.reload();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      this.busy = false;
    }
  }

  render() {
    return html`${this.others.map(
      (w) => html`<button ?disabled=${this.busy} @click=${() => this.open(w.id)}>
        ${t("common.switch")}: ${w.label}
      </button>`,
    )}
    ${this.error ? html`<p class="err">${this.error}</p>` : null}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "other-wallets": OtherWallets;
  }
}
