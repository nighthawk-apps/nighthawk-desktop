import { LitElement, html, css, unsafeCSS } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { api } from "../lib/api";
import { formatDrkAtomic, parseAtomicDecimal } from "../lib/amount";
import { WALLET_SECTIONS, type WalletSection } from "../lib/shell-session";
import { navIconStyles, walletSectionIcon } from "../lib/nav-icons";
import { t } from "../i18n";

@customElement("wallet-chrome")
export class WalletChrome extends LitElement {
  @property() network = "testnet";
  @property() sync = "";
  @property() mining = "";
  @property() section: WalletSection = "summary";
  @property({ type: Boolean }) discreet = false;
  @state() private walletLabel = "";
  @state() private balanceLabel = "";
  @state() private localeTick = 0;

  private onLocale = () => {
    this.localeTick++;
  };

  private onSync = () => {
    void this.refreshBalance();
  };

  static styles = css`
    :host {
      display: block;
      background: var(--color-charcoal-raised);
      color: var(--color-text-body);
      font-family: "Source Sans 3", var(--font-family-display), system-ui, sans-serif;
      box-shadow: var(--chrome-shadow);
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px 20px;
      min-height: 76px;
      padding: 12px 20px;
      box-sizing: border-box;
    }
    .header.street {
      background: var(--art-street-faint, none);
    }
    .identity {
      min-width: 0;
    }
    .name {
      font-family: var(--font-family-display);
      font-size: 21px;
      font-weight: 600;
      line-height: 1.2;
      color: var(--color-text-header);
    }
    .amount {
      font-family: var(--font-family-display);
      font-size: var(--font-size-2xl);
      font-weight: 600;
      color: var(--color-text-header);
    }
    .amount.discreet {
      filter: blur(10px);
      user-select: none;
    }
    .meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: 8px 12px;
      margin-left: auto;
    }
    .pill,
    .sync,
    .mining {
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .pill {
      color: var(--color-accent-muted);
      border: 1px solid var(--color-steel-border-muted);
      border-radius: var(--border-radius-full);
      padding: 4px 10px;
    }
    .sync {
      max-width: 280px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    button.discreet {
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
      background: transparent;
      color: var(--color-text-header);
      border-radius: var(--border-radius-md);
      padding: 8px 12px;
      font-family: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .subnav {
      display: flex;
      overflow-x: auto;
      border-top: 1px solid var(--color-steel-border-muted);
      border-image: var(--rule-top);
      background: transparent;
    }
    .subnav button {
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      border: none;
      border-bottom: 3px solid transparent;
      background: transparent;
      color: var(--color-navigation-muted);
      font-family: inherit;
      font-weight: 600;
      font-size: var(--font-size-md, 1.125rem);
      padding: 14px 18px;
      cursor: pointer;
    }
    ${unsafeCSS(navIconStyles)}
    .subnav button.active {
      color: var(--color-accent);
      border-bottom-color: var(--color-accent);
      border-image: var(--mark-below);
    }
  `;

  /** The list of wallets was changed on the More page. */
  private onWallets = () => {
    void this.refreshLabel();
  };

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-wallets-changed", this.onWallets);
    window.addEventListener("nh-locale-changed", this.onLocale);
    window.addEventListener("nighthawk-sync-updated", this.onSync);
    void this.refreshBalance();
    void this.refreshLabel();
  }

  override disconnectedCallback() {
    window.removeEventListener("nh-wallets-changed", this.onWallets);
    window.removeEventListener("nh-locale-changed", this.onLocale);
    window.removeEventListener("nighthawk-sync-updated", this.onSync);
    super.disconnectedCallback();
  }

  private async refreshBalance() {
    try {
      const parsed = parseAtomicDecimal(await api.walletBalance());
      if (!this.isConnected) return;
      this.balanceLabel = parsed === null ? "—" : `${formatDrkAtomic(parsed)} DRK`;
    } catch {
      if (this.isConnected && !this.balanceLabel) this.balanceLabel = "—";
    }
  }

  private async refreshLabel() {
    try {
      const profiles = await api.walletsList();
      if (!this.isConnected) return;
      const active = profiles.wallets.find((wallet) => wallet.id === profiles.activeId);
      this.walletLabel = active?.label ?? "";
    } catch {
      if (this.isConnected) this.walletLabel = "";
    }
  }

  private choose(section: WalletSection) {
    this.dispatchEvent(
      new CustomEvent("section-change", {
        detail: section,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private toggleDiscreet() {
    this.dispatchEvent(
      new CustomEvent("discreet-change", {
        detail: !this.discreet,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private sectionLabel(section: WalletSection): string {
    switch (section) {
      case "summary":
        return t("wallet.section.summary");
      case "send":
        return t("nav.send");
      case "receive":
        return t("nav.receive");
      case "request":
        return t("nav.request");
      case "transactions":
        return t("wallet.section.transactions");
      case "tokens":
        return t("wallet.section.tokens");
      case "more":
        return t("wallet.section.more");
    }
  }

  render() {
    void this.localeTick;
    const netLabel =
      this.network === "mainnet"
        ? t("network.mainnet")
        : this.network === "testnet"
          ? t("network.testnet")
          : this.network;
    const name = this.walletLabel || t("app.name");
    return html`
      <div class=${this.section === "summary" ? "header street" : "header"}>
        <div class="identity">
          <div class="name">${name}</div>
          <div class="amount ${this.discreet ? "discreet" : ""}" aria-hidden=${this.discreet ? "true" : "false"}>
            ${this.balanceLabel || "—"}
          </div>
        </div>
        <div class="meta">
          <span class="pill">${netLabel}</span>
          ${this.sync ? html`<span class="sync">${this.sync}</span>` : null}
          ${this.mining ? html`<span class="mining">${this.mining}</span>` : null}
          <button
            class="discreet"
            aria-pressed=${this.discreet ? "true" : "false"}
            @click=${this.toggleDiscreet}
          >
            ${this.discreet ? t("wallet.discreet_show") : t("wallet.discreet_hide")}
          </button>
        </div>
      </div>
      <div class="subnav" role="tablist">
        ${WALLET_SECTIONS.map(
          (section) => html`
            <button
              role="tab"
              class=${this.section === section ? "active" : ""}
              aria-selected=${this.section === section ? "true" : "false"}
              @click=${() => this.choose(section)}
            >
              ${walletSectionIcon(section)}
              <span>${this.sectionLabel(section)}</span>
            </button>
          `,
        )}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "wallet-chrome": WalletChrome;
  }
}
