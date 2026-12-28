import { LitElement, html, css, unsafeCSS } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { RAIL_TABS, type AppTab } from "../lib/shell-session";
import { appTabIcon, navIconStyles } from "../lib/nav-icons";
import { t } from "../i18n";

@customElement("app-nav")
export class AppNav extends LitElement {
  @property() active = "wallet";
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
      width: 156px;
      height: 100%;
      flex: none;
      background: var(--color-charcoal-raised);
      font-family: "Source Sans 3", var(--font-family-display), system-ui, sans-serif;
      font-size: var(--font-size-sm, 1rem);
      line-height: 1.2;
    }
    nav {
      display: flex;
      flex-direction: column;
      gap: 4px;
      height: 100%;
      padding: 14px 10px;
      box-sizing: border-box;
      overflow-y: auto;
    }
    button {
      position: relative;
      width: 100%;
      display: flex;
      flex-direction: row;
      align-items: center;
      justify-content: flex-start;
      gap: 10px;
      border: none;
      background: transparent;
      color: var(--color-navigation-muted);
      padding-block: 12px;
      padding-inline: 14px 12px;
      min-height: 48px;
      font-size: inherit;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      text-align: start;
      border-radius: var(--border-radius-md, 8px);
    }
    .label {
      display: block;
      min-width: 0;
      flex: 1;
      overflow-wrap: anywhere;
    }
    ${unsafeCSS(navIconStyles)}
    svg.nav-icon {
      width: 24px;
      height: 24px;
    }
    button.active {
      color: var(--color-accent);
    }
    button.active::before {
      content: "";
      position: absolute;
      inset-inline-start: 0;
      top: 12%;
      height: 76%;
      width: var(--mark-width);
      background: var(--mark-side);
      animation: var(--mark-motion, none);
    }
    @keyframes draw-mark {
      from {
        clip-path: inset(0 0 100% 0);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      button.active::before {
        animation: none;
      }
    }
  `;

  private select(tab: AppTab) {
    this.dispatchEvent(
      new CustomEvent("tab-change", { detail: tab, bubbles: true, composed: true }),
    );
  }

  private label(id: AppTab): string {
    switch (id) {
      case "wallet":
        return t("nav.wallet");
      case "chat":
        return t("nav.chat");
      case "dex":
        return t("nav.dex");
      case "dao":
        return t("nav.dao");
      case "mine":
        return t("nav.mine");
      case "settings":
        return t("nav.settings");
    }
  }

  render() {
    void this.localeTick;
    return html`
      <nav>
        ${RAIL_TABS.map((id) => {
          const label = this.label(id);
          return html`
            <button
              class=${this.active === id ? "active" : ""}
              aria-current=${this.active === id ? "page" : "false"}
              @click=${() => this.select(id)}
              title=${label}
            >
              ${appTabIcon(id)}
              <span class="label">${label}</span>
            </button>
          `;
        })}
      </nav>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "app-nav": AppNav;
  }
}
