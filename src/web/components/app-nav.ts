import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { t } from "../i18n";

@customElement("app-nav")
export class AppNav extends LitElement {
  @property() active = "chat";
  @state() private localeTick = 0;

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
  }

  disconnectedCallback() {
    window.removeEventListener("nh-locale-changed", this.onLocale);
    super.disconnectedCallback();
  }

  private onLocale = () => {
    this.localeTick++;
  };

  static styles = css`
    :host {
      display: block;
      width: 80px;
      height: 100%;
      font-family: var(--font-family-base);
      font-size: var(--font-size-sm);
      line-height: 1.35;
      background: var(--color-charcoal-raised);
    }
    nav {
      display: flex;
      flex-direction: column;
      gap: 4px;
      height: 100%;
      /* Clears the wallpaper NIGHTHAWK wordmark, same gate as the iOS Duo rail. */
      padding: 88px 0 12px;
      box-sizing: border-box;
    }
    button {
      position: relative;
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      border: none;
      background: transparent;
      color: var(--color-navigation-muted);
      padding: 12px 8px;
      min-height: 44px;
      font-size: var(--font-size-xs, 12px);
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      text-align: center;
    }
    button.active {
      color: var(--color-accent);
    }
    /* Full-width button, bar pinned to the rail's left edge. A short label
       such as DEX must not pull the marker inward the way Settings does not. */
    button.active::before {
      content: "";
      position: absolute;
      left: 0;
      top: 10%;
      height: 80%;
      width: 4px;
      background: var(--color-accent);
    }
  `;

  private select(tab: string) {
    this.dispatchEvent(
      new CustomEvent("tab-change", { detail: tab, bubbles: true, composed: true }),
    );
  }

  render() {
    void this.localeTick;
    // Order: Chat → Wallet → DEX → DAO → Mine → Settings
    // Transfer lives under Wallet (Request / Receive / Send).
    const tabs: Array<[string, string]> = [
      ["chat", t("nav.chat")],
      ["wallet", t("nav.wallet")],
      ["dex", t("nav.dex")],
      ["dao", t("nav.dao")],
      ["mine", t("nav.mine")],
      ["settings", t("nav.settings")],
    ];
    return html`
      <nav>
        ${tabs.map(
          ([id, label]) => html`
            <button
              class=${this.active === id ? "active" : ""}
              @click=${() => this.select(id)}
              title=${label}
            >
              ${label}
            </button>
          `,
        )}
      </nav>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "app-nav": AppNav;
  }
}
