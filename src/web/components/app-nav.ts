import { LitElement, html, css, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { RAIL_TABS, type AppTab } from "../lib/shell-session";
import { t } from "../i18n";

function icon(id: AppTab): TemplateResult {
  const body: Record<AppTab, TemplateResult> = {
    wallet: html`<rect x="3" y="6" width="18" height="13" rx="2"></rect>
      <path d="M3 10h18"></path>
      <circle cx="16.5" cy="14.5" r="1"></circle>`,
    chat: html`<path d="M5 6h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-4 3v-3H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"></path>`,
    dex: html`<path d="M7 7h10"></path>
      <path d="M13 4l4 3-4 3"></path>
      <path d="M17 17H7"></path>
      <path d="M11 14l-4 3 4 3"></path>`,
    dao: html`<circle cx="12" cy="6" r="2"></circle>
      <circle cx="6.5" cy="17" r="2"></circle>
      <circle cx="17.5" cy="17" r="2"></circle>
      <path d="M12 8v2.5M10.4 12.2 7.8 15M13.6 12.2l2.6 2.8"></path>`,
    mine: html`<path d="M14 4l6 6-8 8H6v-6z"></path>
      <path d="M4 20h16"></path>`,
    settings: html`<path d="M4 7h16M4 12h16M4 17h16"></path>
      <circle cx="9" cy="7" r="1.6"></circle>
      <circle cx="15" cy="12" r="1.6"></circle>
      <circle cx="8" cy="17" r="1.6"></circle>`,
  };
  return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${body[id]}</svg>`;
}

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
      width: 84px;
      height: 100%;
      flex: none;
      background: var(--color-charcoal-raised);
      font-family: "Source Sans 3", var(--font-family-display), system-ui, sans-serif;
      font-size: 11px;
      line-height: 1.15;
    }
    :host-context([data-theme="cyberpunk"]) {
      background: #080a12;
    }
    nav {
      display: flex;
      flex-direction: column;
      gap: 2px;
      height: 100%;
      padding: 12px 0;
      box-sizing: border-box;
      overflow-y: auto;
    }
    button {
      position: relative;
      width: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      border: none;
      background: transparent;
      color: var(--color-navigation-muted);
      padding: 8px 4px;
      min-height: 56px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      text-align: center;
    }
    .label {
      display: block;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    svg.icon {
      width: 22px;
      height: 22px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    button.active {
      color: var(--color-accent);
    }
    button.active::before {
      content: "";
      position: absolute;
      left: 0;
      top: 12%;
      height: 76%;
      width: 4px;
      background: var(--color-accent);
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
              ${icon(id)}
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
