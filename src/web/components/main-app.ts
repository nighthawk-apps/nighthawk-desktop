import { LitElement, html, css } from "lit";
import { customElement, state } from "lit/decorators.js";
import { api, formatInvokeError, hasNewBlock, type LightSyncState } from "../lib/api";
import { showNotice } from "../lib/confirm";
import { loadSeenFailedSends, nextFailedSend, saveSeenFailedSends } from "../lib/failed-sends";
import { formatLightSyncBanner } from "../lib/sync-label";
import { recordSyncPollFailure, recordSyncPollSuccess } from "../lib/sync-poll";
import {
  DEFAULT_SHELL,
  SHELL_STORAGE_KEY,
  bindShellLifecycle,
  formatShellHash,
  isAppTab,
  isTransferSection,
  isWalletSection,
  resolveShell,
  serializeShell,
  type ShellState,
  type WalletSection,
} from "../lib/shell-session";
import { t } from "../i18n";
import "./onboarding-flow";
import "./other-wallets";

function readInitialShell(): ShellState {
  try {
    const hash = typeof location === "undefined" ? "" : location.hash;
    const stored =
      typeof localStorage === "undefined" ? null : localStorage.getItem(SHELL_STORAGE_KEY);
    return resolveShell(hash, stored);
  } catch {
    return DEFAULT_SHELL;
  }
}

@customElement("main-app")
export class MainApp extends LitElement {
  @state() private phase: "loading" | "onboarding" | "unlock-error" | "recover" | "ready" =
    "loading";
  /** Shown over the open wallet until dismissed. */
  @state() private notice = "";
  @state() private shell: ShellState = readInitialShell();
  @state() private settingsMode: "settings" | "chat" = "settings";
  @state() private network = "testnet";
  @state() private sync = "";
  @state() private mining = "";
  @state() private error = "";
  @state() private screensReady = false;
  @state() private localeTick = 0;
  private syncTimer?: number;
  private syncPollFailures = 0;
  private tellingFailedSends = false;
  /** Height of the last look for failed sends. */
  private failedSendsHeight = -1;
  private unbindShell?: () => void;
  private onLocale = () => {
    this.localeTick++;
  };

  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      height: 100vh;
      height: 100dvh;
      background: var(--color-moonlit, #0e1012);
      color: var(--color-text-body, #c4cbd4);
      font-family: var(--font-family-base);
      font-size: 1rem;
      line-height: 1.45;
      letter-spacing: 0.01em;
    }
    .shell {
      display: flex;
      flex: 1;
      min-height: 0;
      min-width: 0;
    }
    /* The street fills the window behind the wallet summary, faint enough to read over. */
    .shell.street {
      position: relative;
      isolation: isolate;
      background: var(--shell-wallpaper, none);
      background-color: var(--color-moonlit, #0e1012);
    }
    .shell.street::before {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      background: var(--art-street, none);
      opacity: var(--art-street-faint, 0);
      pointer-events: none;
    }
    .pane {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-width: 0;
      min-height: 0;
      position: relative;
      z-index: 1;
      background: var(--shell-wallpaper, none);
      background-color: var(--color-moonlit, #0e1012);
      box-shadow: var(--pane-shadow);
    }
    .shell.street .pane {
      background: var(--art-panel, var(--color-moonlit, #0e1012));
    }
    .shell.street app-nav,
    .shell.street wallet-chrome {
      background: var(--art-panel, var(--color-charcoal-raised));
    }
    .shell.street wallet-switcher {
      background: var(--art-panel, var(--color-charcoal-deep));
    }
    main {
      flex: 1;
      overflow-y: auto;
      min-height: 0;
    }
    chat-screen[hidden] {
      display: none;
    }
    .center {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 100%;
      gap: 12px;
      padding: 24px;
      background: var(--shell-wallpaper, none);
      background-color: var(--color-moonlit, #0e1012);
    }
    .center.street {
      background: var(--art-street, none), var(--shell-wallpaper, none);
      background-color: var(--color-moonlit, #0e1012);
    }
    /* Words get a flat ground of their own over the drawing. */
    .plate {
      padding: 6px 14px;
      border-radius: var(--border-radius-md, 8px);
      background: var(--color-moonlit, #0e1012);
    }
    .err {
      color: var(--color-dangerous);
      max-width: 420px;
      text-align: center;
    }
    .notice {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 16px;
      background: var(--color-dangerous-banner-bg);
      color: var(--color-dangerous-banner-fg);
      font-size: var(--font-size-sm);
    }
    .notice span {
      flex: 1;
    }
    .notice button {
      margin: 0;
    }
    button {
      margin-top: 8px;
      padding: 10px 14px;
      border: var(--frame-border);
      border-image: var(--frame-accent);
      border-radius: var(--border-radius-md, 8px);
      background: var(--fill-accent);
      color: var(--color-on-accent);
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
  `;

  async connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
    this.unbindShell = bindShellLifecycle({
      onFlush: () => this.persistShell(),
      onResume: () => {
        this.shell = readInitialShell();
      },
      onHash: () => {
        this.shell = readInitialShell();
      },
    });
    this.persistShell();
    this.phase = "loading";
    // Until the answer is known, assume there is a wallet: Create must never be offered over one.
    let exists = true;
    try {
      exists = await api.walletExists();
      const status = await api.appStatus();
      this.network = status.network;
      if (!exists) {
        this.phase = "onboarding";
        return;
      }
      if (!status.walletOpen) {
        this.notice = (await api.openWallet()) ?? "";
      }
      await this.ensureScreens();
      this.phase = "ready";
      this.startSyncPolling();
      try {
        const prefs = await api.getPrefs();
        this.network = prefs.network;
      } catch {
        /* keep status.network if transient prefs read fails */
      }
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      this.phase = exists ? "unlock-error" : "onboarding";
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.unbindShell?.();
    this.unbindShell = undefined;
    window.removeEventListener("nh-locale-changed", this.onLocale);
    if (this.syncTimer) {
      window.clearInterval(this.syncTimer);
      this.syncTimer = undefined;
    }
  }

  private persistShell() {
    try {
      localStorage.setItem(SHELL_STORAGE_KEY, serializeShell(this.shell));
      const next = formatShellHash(this.shell);
      if (location.hash !== next) history.replaceState(null, "", next);
    } catch {
      /* A locked-down webview can block storage; the open tab still works in memory. */
    }
  }

  private startSyncPolling() {
    if (this.syncTimer) window.clearInterval(this.syncTimer);
    void this.pollLightSync();
    this.syncTimer = window.setInterval(() => void this.pollLightSync(), 4000);
  }

  private async pollLightSync() {
    try {
      const snap = await api.walletLightSync();
      this.syncPollFailures = recordSyncPollSuccess().consecutive;
      this.sync = formatLightSyncBanner(snap);
      window.dispatchEvent(new CustomEvent("nighthawk-sync-updated", { detail: snap }));
      await this.tellFailedSends(snap);
    } catch (e: unknown) {
      const next = recordSyncPollFailure(this.syncPollFailures);
      this.syncPollFailures = next.consecutive;
      console.warn("background sync poll failed", formatInvokeError(e));
      if (next.surface) {
        this.sync = t("sync.poll_failed");
      }
    }
  }

  /** A payment can fail long after it was sent, on any tab: say so once, in a dialog. */
  private async tellFailedSends(snap: LightSyncState) {
    if (this.tellingFailedSends || !hasNewBlock(snap, this.failedSendsHeight)) return;
    this.tellingFailedSends = true;
    try {
      const txs = await api.walletListTxs();
      this.failedSendsHeight = snap.scannedHeight;
      const seen = loadSeenFailedSends();
      for (let tx = nextFailedSend(txs, seen); tx; tx = nextFailedSend(txs, seen)) {
        const recipient = await api.transactionRecipient(tx.txHash).catch(() => null);
        const to = recipient ? `\n\n${t("wallet.to_prefix")} ${recipient}` : "";
        // A vote or another DAO transaction is no payment.
        const title = tx.summary.includes("Transfer") ? t("chat.payment_failed") : t("dao.failed_title");
        await showNotice(title, t("dao.failed_hint") + to);
        seen.add(tx.txHash);
        saveSeenFailedSends(seen);
      }
    } finally {
      this.tellingFailedSends = false;
    }
  }

  private async retryUnlock() {
    this.error = "";
    this.phase = "loading";
    try {
      this.notice = (await api.openWallet()) ?? "";
      await this.ensureScreens();
      this.phase = "ready";
      this.startSyncPolling();
      try {
        const prefs = await api.getPrefs();
        this.network = prefs.network;
      } catch {
        /* keep current network if transient prefs read fails */
      }
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      this.phase = "unlock-error";
    }
  }

  private async ensureScreens() {
    if (this.screensReady) return;
    await Promise.all([
      import("./app-nav"),
      import("./status-banner"),
      import("./wallet-chrome"),
      import("./wallet-switcher"),
      import("./wallet-screen"),
      import("./transfer-flow"),
      import("./chat-screen"),
      import("./dex-screen"),
      import("./dao-screen"),
      import("./mine-screen"),
      import("./settings-screen"),
    ]);
    this.screensReady = true;
  }

  private openSettings(mode: "settings" | "chat" = "settings") {
    this.settingsMode = mode;
    this.shell = { ...this.shell, tab: "settings" };
    this.persistShell();
  }

  private onTabChange = (e: CustomEvent<string>) => {
    const tab = e.detail;
    if (typeof tab !== "string" || !isAppTab(tab)) return;
    if (tab === "settings") this.settingsMode = "settings";
    this.shell = { ...this.shell, tab };
    this.persistShell();
  };

  private onSectionChange = (e: CustomEvent<WalletSection>) => {
    const section = e.detail;
    if (typeof section !== "string" || !isWalletSection(section)) return;
    this.shell = { ...this.shell, tab: "wallet", section };
    this.persistShell();
  };

  private onOpenTransfer = (e: CustomEvent<"request" | "receive" | "send">) => {
    const section = e.detail;
    if (section !== "request" && section !== "receive" && section !== "send") return;
    this.shell = { ...this.shell, tab: "wallet", section };
    this.persistShell();
  };

  private onOpenWalletMore = () => {
    this.shell = { ...this.shell, tab: "wallet", section: "more" };
    this.persistShell();
  };

  private onDiscreetChange = (e: CustomEvent<boolean>) => {
    if (typeof e.detail !== "boolean") return;
    this.shell = { ...this.shell, discreet: e.detail };
    this.persistShell();
  };

  private onPrefsChanged = async (e: CustomEvent<string | null>) => {
    if (e.detail) this.notice = e.detail;
    const p = await api.getPrefs();
    this.network = p.network;
    const st = await api.appStatus().catch(() => null);
    if (st && !st.walletOpen && (await api.walletExists().catch(() => false))) {
      try {
        this.notice = (await api.openWallet()) ?? "";
      } catch (error: unknown) {
        this.notice = `${t("wallet.could_not_open")} ${formatInvokeError(error)}`;
      }
    }
  };

  private walletBody() {
    const section = this.shell.section;
    if (isTransferSection(section)) {
      return html`<transfer-flow
        ?embedded=${true}
        ?discreet=${this.shell.discreet}
        .initialTab=${section}
      ></transfer-flow>`;
    }
    if (section === "more") {
      return html`
        <wallet-screen view="more" ?discreet=${this.shell.discreet}></wallet-screen>
        <settings-screen
          scope="wallet"
          @prefs-changed=${this.onPrefsChanged}
        ></settings-screen>
      `;
    }
    const view = section === "transactions" || section === "tokens" ? section : "summary";
    return html`<wallet-screen
      view=${view}
      ?discreet=${this.shell.discreet}
      @sync-update=${(e: CustomEvent) => (this.sync = e.detail)}
    ></wallet-screen>`;
  }

  private otherContent() {
    switch (this.shell.tab) {
      case "chat":
        return null;
      case "wallet":
        return this.walletBody();
      case "dex":
        return html`<dex-screen></dex-screen>`;
      case "dao":
        return html`<dao-screen ?discreet=${this.shell.discreet}></dao-screen>`;
      case "mine":
        return html`<mine-screen
          @mine-update=${(e: CustomEvent) => (this.mining = e.detail)}
        ></mine-screen>`;
      case "settings":
        return html`<settings-screen
          scope="app"
          .screenTitle=${this.settingsMode === "chat" ? t("chat.settings") : t("nav.settings")}
          @prefs-changed=${this.onPrefsChanged}
        ></settings-screen>`;
      default:
        return this.walletBody();
    }
  }

  render() {
    void this.localeTick;
    if (this.phase === "loading") {
      return html`<div class=${this.error ? "center" : "center street"}>
        <span class="plate">${t("app.starting")}</span>
        ${this.error ? html`<p class="err">${this.error}</p>` : null}
      </div>`;
    }
    if (this.phase === "unlock-error") {
      return html`<div class="center">
        <p class="err">${t("wallet.could_not_open")}</p>
        ${this.error ? html`<p class="err">${this.error}</p>` : null}
        <button @click=${() => this.retryUnlock()}>${t("common.retry")}</button>
        <button @click=${() => (this.phase = "recover")}>${t("onboarding.restore_from_seed")}</button>
        <other-wallets></other-wallets>
      </div>`;
    }
    if (this.phase === "onboarding" || this.phase === "recover") {
      return html`<onboarding-flow
        ?recover=${this.phase === "recover"}
        @recover-cancelled=${() => (this.phase = "unlock-error")}
        @wallet-ready=${async (e: CustomEvent<string | null>) => {
          this.notice = e.detail ?? "";
          try {
            const prefs = await api.getPrefs();
            this.network = prefs.network;
          } catch {
            /* keep existing network label if prefs read fails */
          }
          await this.ensureScreens();
          this.phase = "ready";
          this.startSyncPolling();
        }}
      ></onboarding-flow>`;
    }
    if (!this.screensReady) {
      return html`<div class="center street">
        <span class="plate">${t("common.loading_wallet")}</span>
      </div>`;
    }
    const onWallet = this.shell.tab === "wallet";
    return html`
      <div
        class=${onWallet && this.shell.section === "summary" ? "shell street" : "shell"}
        @tab-change=${this.onTabChange}
        @section-change=${this.onSectionChange}
        @open-transfer=${this.onOpenTransfer}
        @open-wallet-more=${this.onOpenWalletMore}
        @discreet-change=${this.onDiscreetChange}
      >
        <app-nav active=${onWallet ? "wallet" : this.shell.tab}></app-nav>
        ${onWallet ? html`<wallet-switcher></wallet-switcher>` : null}
        <div class="pane">
          ${this.notice
            ? html`<div class="notice" role="alert">
                <span>${this.notice}</span>
                <button @click=${() => (this.notice = "")}>${t("common.close")}</button>
              </div>`
            : null}
          ${onWallet
            ? html`<wallet-chrome
                network=${this.network}
                sync=${this.sync}
                mining=${this.mining}
                section=${this.shell.section}
                ?discreet=${this.shell.discreet}
              ></wallet-chrome>`
            : html`<status-banner
                network=${this.network}
                sync=${this.sync}
                mining=${this.mining}
              ></status-banner>`}
          <main>
            <chat-screen
              ?hidden=${this.shell.tab !== "chat"}
              @open-chat-settings=${() => this.openSettings("chat")}
            ></chat-screen>
            ${this.otherContent()}
          </main>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "main-app": MainApp;
  }
}
