import { html, type TemplateResult } from "lit";
import type { AppTab, WalletSection } from "./shell-session";

function svg(paths: TemplateResult): TemplateResult {
  return html`<svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
}

export function appTabIcon(id: AppTab): TemplateResult {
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
  return svg(body[id]);
}

export function walletSectionIcon(section: WalletSection): TemplateResult {
  const body: Record<WalletSection, TemplateResult> = {
    summary: html`<path d="M4 4h7v7H4zM13 4h7v4h-7zM13 11h7v9h-7zM4 14h7v6H4z"></path>`,
    send: html`<path d="M4 12h12"></path><path d="M12 6l6 6-6 6"></path>`,
    receive: html`<path d="M20 12H8"></path><path d="M12 6 6 12l6 6"></path>`,
    request: html`<path d="M12 3v12"></path>
      <path d="M8 11h8"></path>
      <path d="M5 18h14"></path>`,
    transactions: html`<path d="M8 6h13"></path>
      <path d="M8 12h13"></path>
      <path d="M8 18h13"></path>
      <path d="M4 6h.01M4 12h.01M4 18h.01"></path>`,
    tokens: html`<circle cx="9" cy="9" r="4"></circle>
      <path d="M9 13c-4 0-6 2-6 4v1h12v-1c0-2-2-4-6-4z"></path>
      <circle cx="17" cy="9" r="2.5"></circle>`,
    more: html`<circle cx="6" cy="12" r="1.5"></circle>
      <circle cx="12" cy="12" r="1.5"></circle>
      <circle cx="18" cy="12" r="1.5"></circle>`,
  };
  return svg(body[section]);
}

/** Shared stroke styling for rail and wallet subnav icons. */
export const navIconStyles = `
  svg.nav-icon {
    flex: none;
    width: 22px;
    height: 22px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
`;