import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getVersion } from "@tauri-apps/api/app";
import { askConfirm } from "../lib/confirm";
import { SEEN_FAILED_SENDS_KEY } from "../lib/failed-sends";
import {
  api,
  formatInvokeError,
  type Network,
  type Prefs,
  type WalletProfiles,
} from "../lib/api";
import { applyTheme, currentTheme, type NighthawkTheme } from "../lib/theme";
import { playNighthawkSound, setSoundsEnabled, soundsEnabled } from "../lib/sounds";
import {
  DELIVERED_IDS_KEY,
  fudOffersEnabled,
  setFudOffersEnabled,
} from "../lib/chat-chrome";
import {
  getLocale,
  setLocale,
  supportedLocales,
  t,
  type LocaleCode,
} from "../i18n";
import nighthawkAppsChalk from "../assets/nighthawk-apps-chalk.png";
import nighthawkAppsChalk2x from "../assets/nighthawk-apps-chalk@2x.png";
import nighthawkAppsPencil from "../assets/nighthawk-apps-pencil.png";
import nighthawkAppsPencil2x from "../assets/nighthawk-apps-pencil@2x.png";

/** Module-level timer so seed clipboard auto-clear fires even if the user navigates away. */
let seedClipboardClearTimer: number | undefined;
const SEED_CLIPBOARD_CLEAR_MS = 60_000;
const SEED_DISPLAY_TIMEOUT_MS = 60_000;
const TLS_TESTNET_LWD = "https://testnet.lightwalletd.com";
// Current Cloudflare edge leaf pin, followed by the retired leaf pin as a backup.
const TLS_TESTNET_PIN =
  "83d425ec954124cfc9e52e4d81068f63a696c817e591cae7361ef8d07f3513b1929013608829dd48731021e49e08c09dfe8dbfed1d9022a14d4548799b6b2ff2";
const LOCAL_LWD = "http://127.0.0.1:9067";

function lwdPresetId(url: string): string {
  const bare = url.trim().replace(/\/$/, "").replace(/:443$/, "");
  if (bare === TLS_TESTNET_LWD) return "tls-testnet";
  if (bare === "http://127.0.0.1:9067" || bare === "tcp://127.0.0.1:9067") return "local";
  return "custom";
}

@customElement("settings-screen")
export class SettingsScreen extends LitElement {
  /** When opened from chat chrome, show "Chat Settings" as the screen title. */
  @property({ type: String }) screenTitle = "Settings";
  /** Rail Settings is the app, including seed backup. Wallet → More is profiles. */
  @property() scope: "app" | "wallet" = "app";
  @state() private prefs: Prefs | null = null;
  @state() private backup: string[] = [];
  @state() private backupCopied = false;
  @state() private message = "";
  @state() private error = "";
  @state() private artiRunning = false;
  @state() private wallets: WalletProfiles | null = null;
  @state() private theme: NighthawkTheme = currentTheme();
  @state() private newWalletLabel = "";
  @state() private renameLabel = "";
  @state() private appVersion = "";
  @state() private locale: LocaleCode = getLocale();
  @state() private nhid = "";
  private backupHideTimer?: number;
  private backupCopiedTimer?: number;

  static styles = css`
    :host {
      display: block;
      padding: 20px;
    }
    [hidden] {
      display: none !important;
    }
    .card {
      background: var(--color-charcoal-raised);
      border: 1px solid var(--color-steel-border-muted);
      border-radius: var(--border-radius-lg);
      padding: 16px;
      margin-bottom: 12px;
      border-image: var(--frame-card);
    }
    h2.screen-title {
      margin: 0 0 16px;
      font-family: var(--font-family-display);
      font-size: var(--font-size-xl);
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--color-text-header);
    }
    h3 {
      margin: 0 0 12px;
      font-size: var(--font-size-lg);
    }
    h4 {
      margin: 16px 0 4px;
      font-size: var(--font-size-md);
      color: var(--color-text-header);
    }
    h4:first-of-type {
      margin-top: 0;
    }
    .maker {
      display: flex;
      align-items: center;
      gap: 12px;
      font-family: var(--font-family-display);
      font-size: var(--font-size-lg);
      color: var(--color-text-header);
    }
    code.nhid {
      display: block;
      margin: 8px 0;
      word-break: break-all;
      font-family: var(--font-family-mono);
      font-size: var(--font-size-sm);
      color: var(--color-accent-muted);
    }
    label {
      display: block;
      margin-top: 10px;
      font-size: var(--font-size-sm);
      color: var(--color-text-muted);
    }
    input,
    select {
      width: 100%;
      box-sizing: border-box;
      margin-top: 6px;
      padding: 10px;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
      background: var(--color-elevated);
      color: var(--color-text-header);
      font-family: inherit;
      accent-color: var(--control-accent);
    }
    input:focus,
    select:focus {
      border-image: var(--frame-accent);
    }
    button {
      margin-top: 12px;
      margin-inline-end: 8px;
      padding: 10px 14px;
      border: var(--frame-border);
      border-image: var(--frame-accent);
      border-radius: var(--border-radius-md);
      background: var(--fill-accent);
      color: var(--color-on-accent);
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
    button.danger {
      background: var(--color-dangerous-banner-bg);
      color: var(--color-dangerous-banner-fg);
      border-image: var(--frame-danger);
    }
    button.secondary {
      background: var(--color-secondary-fill);
      color: var(--color-text-header);
      border-image: var(--frame);
    }
    button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .words {
      font-size: var(--font-size-sm);
      word-break: break-word;
      color: var(--color-accent-muted);
    }
    .msg {
      color: var(--color-accent-muted);
    }
    .err {
      color: var(--color-dangerous);
    }
    .hint {
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .row {
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
    }
    .wallet-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-bottom: 12px;
    }
    .wallet-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 10px 12px;
      border-radius: var(--border-radius-md);
      background: var(--color-elevated);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
    }
    .wallet-item.active {
      border-color: var(--color-accent);
      border-image: var(--frame-accent);
    }
    .wallet-item-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .wallet-item-actions button {
      margin: 0;
      padding: 6px 10px;
      font-size: var(--font-size-xs);
    }
  `;

  async connectedCallback() {
    super.connectedCallback();
    this.prefs = await api.getPrefs();
    if (this.prefs && this.prefs.unifOmrV4 === undefined) {
      this.prefs.unifOmrV4 = false;
    }
    if (this.prefs && this.prefs.disableDirectConnection === undefined) {
      this.prefs.disableDirectConnection = false;
    }
    try {
      this.artiRunning = await api.artiStatus();
      this.wallets = await api.walletsList();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
    try {
      this.appVersion = await getVersion();
    } catch {
      this.appVersion = "";
    }
    try {
      const card = await api.dmMyContactCard(this.prefs?.chatNick || null);
      this.nhid = card.nhid || "";
    } catch {
      this.nhid = "";
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.clearBackupDisplay();
  }

  private clearBackupDisplay() {
    this.backup = [];
    this.backupCopied = false;
    if (this.backupHideTimer) {
      window.clearTimeout(this.backupHideTimer);
      this.backupHideTimer = undefined;
    }
    if (this.backupCopiedTimer) {
      window.clearTimeout(this.backupCopiedTimer);
      this.backupCopiedTimer = undefined;
    }
  }

  private async copyBackupSeed() {
    if (!this.backup.length) return;
    const phrase = this.backup.join(" ");
    try {
      await navigator.clipboard.writeText(phrase);
      this.backupCopied = true;
      this.message = t("settings.seed_copied_msg");
      if (this.backupCopiedTimer) window.clearTimeout(this.backupCopiedTimer);
      this.backupCopiedTimer = window.setTimeout(() => {
        this.backupCopied = false;
      }, 3000);
      if (seedClipboardClearTimer) window.clearTimeout(seedClipboardClearTimer);
      seedClipboardClearTimer = window.setTimeout(() => {
        seedClipboardClearTimer = undefined;
        void api.clearOsClipboard().catch(() => undefined);
        void navigator.clipboard.writeText("").catch(() => undefined);
      }, SEED_CLIPBOARD_CLEAR_MS);
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async save() {
    if (!this.prefs) return;
    this.error = "";
    this.message = "";
    try {
      const warning = await api.setPrefs(this.prefs);
      this.prefs = await api.getPrefs();
      this.artiRunning = await api.artiStatus();
      this.message = t("settings.prefs_saved");
      this.dispatchEvent(
        new CustomEvent("prefs-changed", { detail: warning, bubbles: true, composed: true }),
      );
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      this.prefs = await api.getPrefs().catch(() => this.prefs);
    }
  }

  private applyLwdPreset(id: string) {
    const prefs = this.prefs;
    if (!prefs || id === "custom") return;
    if (id === "tls-testnet") {
      prefs.lightwalletUrl = TLS_TESTNET_LWD;
      prefs.lightwalletTlsPinSha256 = TLS_TESTNET_PIN;
    } else if (id === "local") {
      prefs.lightwalletUrl = LOCAL_LWD;
      prefs.lightwalletTlsPinSha256 = null;
    }
    this.requestUpdate();
  }

  private async switchNetwork(n: Network) {
    this.error = "";
    this.message = "";
    try {
      const warning = await api.setNetwork(n);
      this.prefs = await api.getPrefs();
      this.message = t("settings.network_set", {
        network: n === "mainnet" ? t("network.mainnet") : t("network.testnet"),
      });
      this.dispatchEvent(
        new CustomEvent("prefs-changed", { detail: warning, bubbles: true, composed: true }),
      );
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      this.prefs = await api.getPrefs().catch(() => this.prefs);
    }
  }

  private async doBackup() {
    if (!(await askConfirm({ message: t("settings.confirm_show_seed"), action: t("settings.show_seed_backup") }))) {
      return;
    }
    this.error = "";
    try {
      this.backup = await api.backupMnemonic();
      this.message = t("settings.seed_shown_msg");
      if (this.backupHideTimer) window.clearTimeout(this.backupHideTimer);
      this.backupHideTimer = window.setTimeout(() => {
        this.clearBackupDisplay();
      }, SEED_DISPLAY_TIMEOUT_MS);
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async wipe() {
    const active = this.wallets?.wallets.find((w) => w.id === this.wallets?.activeId);
    const label = active?.label ?? t("app.name");
    if (!(await askConfirm({ message: t("settings.confirm_wipe", { label }), action: t("settings.wipe_wallet"), danger: true }))) return;
    this.error = "";
    try {
      this.clearBackupDisplay();
      await api.clearOsClipboard().catch(() => undefined);
      await navigator.clipboard?.writeText("").catch(() => undefined);
      await api.wipeWallet();
      try {
        localStorage.removeItem("nighthawk-fud-queue");
        localStorage.removeItem(DELIVERED_IDS_KEY);
        localStorage.removeItem(SEEN_FAILED_SENDS_KEY);
        // Holds a payment request that was opened from chat.
        sessionStorage.clear();
      } catch {
        /* ignore storage access errors during wipe */
      }
      location.reload();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async toggleArti() {
    this.error = "";
    try {
      if (this.artiRunning) {
        await api.artiStop();
      } else {
        await api.artiStart();
      }
      this.artiRunning = await api.artiStatus();
      this.message = this.artiRunning
        ? t("settings.arti_started_msg")
        : t("settings.arti_stopped_msg");
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async createWalletProfile() {
    this.error = "";
    try {
      await api.walletsCreate(
        this.newWalletLabel || t("settings.wallet_default_new_name"),
      );
      this.wallets = await api.walletsList();
      this.message = t("settings.wallet_created_msg");
      playNighthawkSound("receive");
      location.reload();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async switchWallet(id: string) {
    this.error = "";
    try {
      await api.walletsSwitch(id);
      this.message = t("settings.wallet_switched_msg");
      location.reload();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async renameWallet() {
    if (!this.wallets) return;
    this.error = "";
    const id = this.wallets.activeId;
    const label = this.renameLabel.trim();
    if (!label) {
      this.error = t("settings.wallet_enter_label");
      return;
    }
    try {
      await api.walletsRename(id, label);
      this.wallets = await api.walletsList();
      window.dispatchEvent(new Event("nh-wallets-changed"));
      this.renameLabel = "";
      this.message = t("settings.wallet_renamed_msg");
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async removeWallet(id: string, label: string) {
    if (!this.wallets) return;
    this.error = "";
    if (id === "default") {
      this.error = t("settings.wallet_cannot_remove_primary");
      return;
    }
    if (id === this.wallets.activeId) {
      this.error = t("settings.wallet_switch_to_remove");
      return;
    }
    if (!(await askConfirm({ message: t("settings.wallet_confirm_remove", { label }), action: t("common.remove"), danger: true }))) {
      return;
    }
    try {
      await api.walletsRemove(id);
      this.wallets = await api.walletsList();
      window.dispatchEvent(new Event("nh-wallets-changed"));
      this.message = t("settings.wallet_removed_msg", { label });
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private openWalletMore() {
    this.dispatchEvent(
      new CustomEvent("open-wallet-more", { bubbles: true, composed: true }),
    );
  }

  private renderBackupCard() {
    return html`
      <div class="card">
        <h3>${t("settings.backup_heading")}</h3>
        <div class="row">
          <button @click=${this.doBackup}>${t("settings.show_seed_backup")}</button>
        </div>
        ${this.backup.length
          ? html`
              <div style="margin-top: 12px">
                <p class="words">${this.backup.join(" ")}</p>
                <div class="row">
                  <button class="secondary" @click=${this.copyBackupSeed}>
                    ${this.backupCopied
                      ? t("settings.seed_copied_btn")
                      : t("settings.copy_seed_phrase")}
                  </button>
                  <button class="secondary" @click=${this.clearBackupDisplay}>
                    ${t("settings.hide_seed")}
                  </button>
                </div>
              </div>
            `
          : null}
      </div>
    `;
  }

  private async copyNighthawkId() {
    if (!this.nhid) return;
    try {
      await navigator.clipboard.writeText(this.nhid);
      this.message = t("chat.nighthawk_id_copied");
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  /** The Nighthawk Apps mark by its name: pencil on the light themes, chalk on the dark ones. */
  private renderNighthawkApps() {
    const light = this.theme === "light" || this.theme === "paper";
    const mark = light ? nighthawkAppsPencil : nighthawkAppsChalk;
    const mark2x = light ? nighthawkAppsPencil2x : nighthawkAppsChalk2x;
    return html`<div class="maker">
      <img src=${mark} srcset="${mark} 1x, ${mark2x} 2x" width="48" height="48" alt="" />
      Nighthawk Apps
    </div>`;
  }

  render() {
    const p = this.prefs;
    if (!p) return html`<p>${t("common.loading")}</p>`;
    return html`
      <h2 class="screen-title">${this.scope === "wallet"
        ? t("wallet.section.more")
        : this.screenTitle === "Settings"
          ? t("nav.settings")
          : this.screenTitle}</h2>
      <div ?hidden=${this.scope !== "app"}>
      <div class="card">
        <h3>${t("settings.display")}</h3>
        <label>${t("settings.language")}</label>
        <select
          @change=${(e: Event) => {
            const next = (e.target as HTMLSelectElement).value as LocaleCode;
            this.locale = next;
            setLocale(next);
            this.requestUpdate();
          }}
        >
          ${supportedLocales.map(
            (loc) =>
              html`<option value=${loc.code} .selected=${loc.code === this.locale}>${loc.label}</option>`,
          )}
        </select>
        <label>${t("settings.theme")}</label>
        <select
          .value=${this.theme}
          @change=${(e: Event) => {
            const next = (e.target as HTMLSelectElement).value as NighthawkTheme;
            this.theme = next;
            applyTheme(next);
          }}
        >
          <option value="cyberpunk">${t("settings.theme_cyberpunk")}</option>
          <option value="stealth">${t("settings.theme_stealth")}</option>
          <option value="midnight">${t("settings.theme_midnight")}</option>
          <option value="pro">${t("settings.theme_pro")}</option>
          <option value="light">${t("settings.theme_light")}</option>
          <option value="paper">${t("settings.theme_paper")}</option>
        </select>
      </div>
      <div class="card">
        <h3>${t("nav.chat")}</h3>
        <label>${t("chat.nick")}</label>
        <input
          .value=${p.chatNick}
          @input=${(e: Event) => {
            p.chatNick = (e.target as HTMLInputElement).value;
            this.requestUpdate();
          }}
        />
        <label class="row">
          <input
            type="checkbox"
            .checked=${fudOffersEnabled()}
            @change=${(e: Event) =>
              setFudOffersEnabled((e.target as HTMLInputElement).checked)}
          />
          ${t("settings.fud_offers")}
        </label>
        ${this.nhid
          ? html`
              <label>${t("chat.nighthawk_id")}</label>
              <code class="nhid">${this.nhid}</code>
              <div class="row">
                <button type="button" @click=${() => this.copyNighthawkId()}>
                  ${t("chat.copy_nighthawk_id")}
                </button>
              </div>
            `
          : null}
        <p class="hint">${t("chat.calls_mobile_only")}</p>
        <div class="row">
          <button @click=${this.save}>${t("common.save")}</button>
        </div>
      </div>
      <div class="card">
        <h3>${t("settings.security_heading")}</h3>
        <p>${t("settings.security_notice")}</p>
      </div>
      ${this.renderBackupCard()}
        <div class="card">
          <h3>${t("settings.wallets_heading")}</h3>
          <div class="row">
            <button class="secondary" @click=${this.openWalletMore}>
              ${t("settings.wallets_heading")}
            </button>
          </div>
        </div>
      </div>
      ${this.scope === "wallet"
        ? html`
      ${this.renderBackupCard()}
      <div class="card">
        <h3>${t("settings.wallets_heading")}</h3>
        ${this.wallets
          ? html`
              <div class="wallet-list">
                ${this.wallets.wallets.map((w) => {
                  const isActive = w.id === this.wallets!.activeId;
                  const isDefault = w.id === "default";
                  return html`
                    <div class="wallet-item ${isActive ? "active" : ""}">
                      <div>
                        <strong>${w.label}</strong>
                        ${isActive
                          ? html` <span class="msg">${t("settings.wallet_active_tag")}</span>`
                          : null}
                        ${isDefault
                          ? html`<div class="hint">
                              ${t("nav.settings")}: ${t("settings.wipe_wallet")}
                            </div>`
                          : isActive
                            ? html`<div class="hint">
                                ${t("settings.wallet_switch_to_remove")}
                              </div>`
                            : null}
                      </div>
                      <div class="wallet-item-actions">
                        ${!isActive
                          ? html`
                              <button
                                class="secondary"
                                @click=${() => this.switchWallet(w.id)}
                              >
                                ${t("common.switch")}
                              </button>
                            `
                          : null}
                        ${!isDefault
                          ? html`
                              <button
                                class="danger"
                                ?disabled=${isActive}
                                title=${isActive
                                  ? t("settings.wallet_switch_to_remove")
                                  : `${t("wallet.remove")}: ${w.label}`}
                                @click=${() => this.removeWallet(w.id, w.label)}
                              >
                                ${t("common.remove")}
                              </button>
                            `
                          : null}
                      </div>
                    </div>
                  `;
                })}
              </div>
            `
          : null}
        <div class="row">
          <input
            placeholder=${t("settings.wallet_new_label")}
            .value=${this.newWalletLabel}
            @input=${(e: Event) =>
              (this.newWalletLabel = (e.target as HTMLInputElement).value)}
          />
          <button class="secondary" @click=${this.createWalletProfile}>
            ${t("wallet.add")}
          </button>
        </div>
        <div class="row">
          <input
            placeholder=${t("settings.wallet_rename_placeholder")}
            .value=${this.renameLabel}
            @input=${(e: Event) =>
              (this.renameLabel = (e.target as HTMLInputElement).value)}
          />
          <button class="secondary" @click=${this.renameWallet}>
            ${t("common.rename")}
          </button>
        </div>
      </div>
        `
        : null}
      <div ?hidden=${this.scope !== "app"}>
      <div class="card">
        <h3>${t("network.label")}</h3>
        <h4>${t("settings.server_heading")}</h4>
        <select
          .value=${p.network}
          @change=${(e: Event) =>
            this.switchNetwork((e.target as HTMLSelectElement).value as Network)}
        >
          <option value="testnet">${t("network.testnet")}</option>
          <option value="mainnet">${t("network.mainnet")}</option>
        </select>
        <label>${t("settings.lwd_url")}</label>
        <select
          .value=${lwdPresetId(p.lightwalletUrl)}
          @change=${(e: Event) => this.applyLwdPreset((e.target as HTMLSelectElement).value)}
        >
          <option value="tls-testnet">testnet.lightwalletd.com (TLS)</option>
          <option value="local">127.0.0.1:9067</option>
          <option value="custom">${t("settings.lwd_custom")}</option>
        </select>
        <input
          .value=${p.lightwalletUrl}
          @input=${(e: Event) => {
            p.lightwalletUrl = (e.target as HTMLInputElement).value;
            this.requestUpdate();
          }}
        />
        <label>${t("settings.lwd_tls_pin")}</label>
        <input
          placeholder=${t("settings.tls_pin_placeholder")}
          .value=${p.lightwalletTlsPinSha256 ?? ""}
          @input=${(e: Event) => {
            const v = (e.target as HTMLInputElement).value.trim();
            p.lightwalletTlsPinSha256 = v || null;
            this.requestUpdate();
          }}
        />
        <label>${t("settings.stratum_url")}</label>
        <input
          .value=${p.stratumUrl}
          @input=${(e: Event) => {
            p.stratumUrl = (e.target as HTMLInputElement).value;
            this.requestUpdate();
          }}
        />
        <label>${t("settings.stratum_tls_fingerprint")}</label>
        <input
          placeholder=${t("settings.stratum_tls_fingerprint_placeholder")}
          .value=${p.stratumTlsFingerprintSha256 ?? ""}
          @input=${(e: Event) => {
            const v = (e.target as HTMLInputElement).value.trim();
            p.stratumTlsFingerprintSha256 = v || null;
            this.requestUpdate();
          }}
        />
        <div class="hint">${t("settings.stratum_tls_fingerprint_hint")}</div>
        <h4>${t("settings.privacy_transport")}</h4>
        <select
          .value=${p.useNym ? "nym" : p.useTor ? "tor" : p.disableDirectConnection ? "tor" : "direct"}
          @change=${(e: Event) => {
            const mode = (e.target as HTMLSelectElement).value;
            if (mode === "direct" && p.disableDirectConnection) {
              (e.target as HTMLSelectElement).value = p.useNym ? "nym" : "tor";
              return;
            }
            p.useNym = mode === "nym";
            p.useTor = mode === "tor";
            this.requestUpdate();
          }}
        >
          <option value="nym">${t("settings.transport_nym")}</option>
          <option value="tor">${t("settings.transport_tor")}</option>
          <option value="direct" ?disabled=${Boolean(p.disableDirectConnection)}>${t("settings.transport_direct")}</option>
        </select>
        <label>${t("settings.tor_socks_port")}</label>
        <input
          type="number"
          .value=${String(p.torSocksPort)}
          @input=${(e: Event) => {
            p.torSocksPort = Number((e.target as HTMLInputElement).value) || 9150;
            this.requestUpdate();
          }}
        />
        <label>${t("settings.nym_socks_port")}</label>
        <input
          type="number"
          .value=${String(p.nymSocksPort ?? 1080)}
          @input=${(e: Event) => {
            p.nymSocksPort = Number((e.target as HTMLInputElement).value) || 1080;
            this.requestUpdate();
          }}
        />
        <div class="row">
          <button @click=${this.save}>${t("common.save")}</button>
          <button class="secondary" @click=${this.toggleArti}>
            ${this.artiRunning ? t("settings.stop_arti") : t("settings.start_arti")}
          </button>
          <span class="msg">
            ${t("settings.arti_status", {
              state: this.artiRunning
                ? t("settings.arti_running")
                : t("settings.arti_stopped"),
            })}
          </span>
        </div>
      </div>
      <div class="card">
        <h3>${t("settings.advanced")}</h3>
        <label class="row">
          <input
            type="checkbox"
            .checked=${soundsEnabled()}
            @change=${(e: Event) => {
              setSoundsEnabled((e.target as HTMLInputElement).checked);
              this.requestUpdate();
            }}
          />
          ${t("settings.sounds")}
        </label>
        <p class="hint">${t("settings.sounds_detail")}</p>
        <label>
          <input
            type="checkbox"
            .checked=${Boolean(p.unifOmrV4)}
            @change=${(e: Event) => {
              p.unifOmrV4 = (e.target as HTMLInputElement).checked;
              this.requestUpdate();
            }}
          />
          ${t("settings.experimental_omr")}
        </label>
        <p class="msg">${t("settings.experimental_omr_hint")}</p>
        <label>
          <input
            type="checkbox"
            .checked=${Boolean(p.disableDirectConnection)}
            @change=${async (e: Event) => {
              const el = e.target as HTMLInputElement;
              if (el.checked && !p.disableDirectConnection) {
                const message = t("settings.confirm_disable_direct");
                if (!(await askConfirm({ message, action: t("settings.disable_direct") }))) {
                  el.checked = false;
                  return;
                }
                if (!p.useTor && !p.useNym) {
                  p.useNym = true;
                }
              }
              p.disableDirectConnection = el.checked;
              this.requestUpdate();
            }}
          />
          ${t("settings.disable_direct")}
        </label>
        <p class="msg">${t("settings.disable_direct_hint")}</p>
        <div class="row">
          <button @click=${this.save}>${t("common.save")}</button>
          <button class="danger" @click=${this.wipe}>
            ${t("settings.wipe_wallet")}
          </button>
        </div>
      </div>
      <div class="card">
        <h3>${t("nav.about")}</h3>
        ${this.renderNighthawkApps()}
        ${this.appVersion ? html`<p class="status">${this.appVersion}</p>` : null}
        <p style="white-space: pre-line">${t("settings.about_line")}</p>
        <h3>${t("settings.about_legal_header")}</h3>
        <p>${t("settings.about_legal_info")}</p>
      </div>
      </div>
      ${this.message ? html`<p class="msg">${this.message}</p>` : null}
      ${this.error ? html`<p class="err">${this.error}</p>` : null}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-screen": SettingsScreen;
  }
}
