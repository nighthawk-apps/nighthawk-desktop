import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { api, formatInvokeError, type WalletProfiles } from "../lib/api";
import { t } from "../i18n";

/** Second column when this install has more than one wallet profile. */
@customElement("wallet-switcher")
export class WalletSwitcher extends LitElement {
  @property({ type: Boolean, reflect: true }) open = false;
  @state() private profiles: WalletProfiles | null = null;
  @state() private error = "";
  @state() private busy = false;
  @state() private localeTick = 0;

  private onLocale = () => {
    this.localeTick++;
  };

  /** The list of wallets was changed on the More page. */
  private onWallets = () => {
    void this.reload();
  };

  static styles = css`
    :host {
      display: none;
      width: 200px;
      height: 100%;
      flex: none;
      box-sizing: border-box;
      background: var(--color-charcoal-deep);
      border-right: 1px solid var(--color-steel-border-muted);
      font-family: "Source Sans 3", var(--font-family-display), system-ui, sans-serif;
    }
    :host([open]) {
      display: flex;
      flex-direction: column;
    }
    :host-context([data-theme="cyberpunk"]) {
      background: #080a12;
    }
    .title {
      margin: 0;
      padding: 16px 14px 8px;
      font-family: var(--font-family-display);
      font-size: var(--font-size-sm);
      font-weight: 600;
      color: var(--color-text-header);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0 8px;
      overflow-y: auto;
      flex: 1;
    }
    li {
      margin: 0;
    }
    button.wallet {
      width: 100%;
      text-align: start;
      border: none;
      border-radius: var(--border-radius-md);
      background: transparent;
      color: var(--color-text-body);
      font-family: inherit;
      font-weight: 600;
      padding: 10px 8px;
      cursor: pointer;
    }
    button.wallet.active {
      background: var(--color-accent-subtle-container);
      color: var(--color-text-header);
      cursor: default;
    }
    button.add {
      margin: 8px;
      border: 1px solid var(--color-steel-border);
      background: transparent;
      color: var(--color-text-header);
      border-radius: var(--border-radius-md);
      padding: 10px 12px;
      font-family: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .err {
      color: var(--color-dangerous);
      font-size: var(--font-size-xs);
      padding: 0 12px 8px;
    }
  `;

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
    window.addEventListener("nh-wallets-changed", this.onWallets);
    void this.reload();
  }

  override disconnectedCallback() {
    window.removeEventListener("nh-locale-changed", this.onLocale);
    window.removeEventListener("nh-wallets-changed", this.onWallets);
    super.disconnectedCallback();
  }

  private async reload() {
    try {
      const profiles = await api.walletsList();
      if (!this.isConnected) return;
      this.profiles = profiles;
      this.open = profiles.wallets.length > 1;
    } catch {
      if (!this.isConnected) return;
      this.open = false;
    }
  }

  private async switchTo(id: string) {
    if (!this.profiles || id === this.profiles.activeId || this.busy) return;
    this.busy = true;
    this.error = "";
    try {
      await api.walletsSwitch(id);
      location.reload();
    } catch (e: unknown) {
      if (!this.isConnected) return;
      this.error = formatInvokeError(e);
      this.busy = false;
    }
  }

  private openMore() {
    this.dispatchEvent(
      new CustomEvent("open-wallet-more", { bubbles: true, composed: true }),
    );
  }

  render() {
    void this.localeTick;
    const profiles = this.profiles;
    if (!profiles || profiles.wallets.length < 2) return html``;
    const sorted = [...profiles.wallets].sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
    );
    return html`
      <h2 class="title">${t("settings.wallets_heading")}</h2>
      <ul>
        ${sorted.map(
          (wallet) => html`
            <li>
              <button
                class="wallet ${wallet.id === profiles.activeId ? "active" : ""}"
                aria-current=${wallet.id === profiles.activeId ? "true" : "false"}
                ?disabled=${this.busy && wallet.id !== profiles.activeId}
                @click=${() => this.switchTo(wallet.id)}
              >
                ${wallet.label}
              </button>
            </li>
          `,
        )}
      </ul>
      ${this.error ? html`<p class="err">${this.error}</p>` : null}
      <button class="add" @click=${this.openMore}>${t("wallet.add")}</button>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "wallet-switcher": WalletSwitcher;
  }
}
