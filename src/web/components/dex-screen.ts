import { LitElement, html, css } from "lit";
import { customElement, state } from "lit/decorators.js";
import { t } from "../i18n";

@customElement("dex-screen")
export class DexScreen extends LitElement {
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
      padding: 20px;
    }
    h2.screen-title {
      margin: 0 0 13px;
      font-family: var(--font-family-display);
      font-size: var(--font-size-xl);
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--color-text-header);
    }
    .subtitle {
      margin: 0 0 10px;
      font-size: var(--font-size-md);
      color: var(--color-text-muted);
    }
    .body {
      margin: 0;
      font-size: var(--font-size-md);
      color: var(--color-text-body);
      max-width: 36rem;
      line-height: 1.45;
    }
    .empty {
      max-width: 28rem;
      margin: 48px auto;
      text-align: center;
    }
    .mark {
      width: 56px;
      height: 56px;
      stroke: var(--color-accent);
      fill: none;
      stroke-width: 1.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    button {
      margin-top: 16px;
      border: var(--frame-border);
      border-image: var(--frame-accent);
      border-radius: var(--border-radius-md);
      background: var(--fill-accent);
      color: var(--color-on-accent);
      font-family: inherit;
      font-weight: 600;
      padding: 12px 16px;
      cursor: pointer;
    }
  `;

  render() {
    void this.localeTick;
    return html`
      <div class="empty">
        <svg class="mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 7h10"></path>
          <path d="M13 4l4 3-4 3"></path>
          <path d="M17 17H7"></path>
          <path d="M11 14l-4 3 4 3"></path>
        </svg>
        <h2 class="screen-title">${t("nav.dex")}</h2>
        <p class="subtitle">${t("common.coming_soon")}</p>
        <p class="body">${t("dex.description")}</p>
        <button
          @click=${() =>
            this.dispatchEvent(
              new CustomEvent("tab-change", {
                detail: "wallet",
                bubbles: true,
                composed: true,
              }),
            )}
        >
          ${t("nav.wallet")}
        </button>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "dex-screen": DexScreen;
  }
}
