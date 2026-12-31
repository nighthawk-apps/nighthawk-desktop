import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import QRCode from "qrcode";
import { askConfirm } from "../lib/confirm";
import { isFailedSend } from "../lib/failed-sends";
import {
  api,
  formatInvokeError,
  hasNewBlock,
  isNoticeTxHash,
  spendReady,
  type LightSyncState,
  type MintAuthority,
  type TokenBalance,
  type TxRecord,
} from "../lib/api";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { formatDrkAtomic, formatNetDrk, MAX_TOKEN_ATOMIC, parseAtomicDecimal, parseDrkAtomic } from "../lib/amount";
import { addressLooksValid } from "../lib/payment-uri";
import {
  formatLightSyncBanner,
  formatLightSyncMethod,
  isLightSyncLive,
  isOmrHalted,
  isOmrOverflow,
} from "../lib/sync-label";
import { formatTxTime } from "../lib/tx-time";
import { getLocale, t } from "../i18n";
import { playNighthawkSound } from "../lib/sounds";
import "./flow-sync-wave";

@customElement("wallet-screen")
export class WalletScreen extends LitElement {
  @state() private balance = 0n;
  @state() private address = "";
  @state() private sync = "";
  @state() private syncDetail: LightSyncState | null = null;
  @state() private txs: TxRecord[] = [];
  private txSeen: Set<string> | null = null;
  @state() private tokens: TokenBalance[] = [];
  @state() private mintAuthorities: MintAuthority[] = [];
  @state() private txExtra: Record<string, { memo?: string; recipient?: string }> =
    {};
  @state() private qr = "";
  @state() private error = "";
  @state() private tokenMessage = "";
  @state() private reorgMsg = "";
  @state() private refreshing = false;
  @state() private switchingToTrial = false;
  @state() private tokenBusy = false;
  @state() private showGenerateToken = false;
  @state() private newTokenAlias = "";
  @state() private mintTargetTokenId = "";
  @state() private mintAmount = "";
  @state() private mintRecipient = "";
  @state() private localeTick = 0;
  /** Which wallet sub-page this instance draws. Transfer tabs live in the shell. */
  @property({ reflect: true }) view: "summary" | "transactions" | "tokens" | "more" = "summary";
  @property({ type: Boolean }) discreet = false;
  private unlistenReorg?: UnlistenFn;
  private onLocale = () => {
    this.localeTick++;
  };
  private shownHeight = -1;
  private reloading = false;
  private onShellSync = (e: Event) => {
    const snap = (e as CustomEvent<LightSyncState>).detail;
    if (!snap) return;
    this.applySync(snap);
    void api
      .walletBalance()
      .then((b) => {
        const parsed = parseAtomicDecimal(b);
        const changed = parsed !== null && parsed !== this.balance;
        if (changed) this.balance = parsed;
        // The payment behind the change belongs in the list too.
        if (this.txSeen && (changed || hasNewBlock(snap, this.shownHeight))) {
          void this.reload(true);
        }
      })
      .catch(() => {
        /* ignore transient balance poll error */
      });
  };

  static styles = css`
    :host {
      display: block;
      padding: 20px;
    }
    :host([view="more"]) {
      padding: 12px 20px 0;
    }
    .balance {
      font-family: var(--font-family-display);
      font-size: var(--font-size-3xl);
      line-height: 1.25;
      letter-spacing: 0.01em;
      color: var(--color-text-header);
      font-weight: 600;
    }
    .balance.discreet,
    .discreet {
      filter: blur(10px);
      user-select: none;
    }
    .sub {
      color: var(--color-text-muted);
      font-size: var(--font-size-sm);
      margin-bottom: 8px;
    }
    .sync-card {
      background: var(--color-charcoal-raised);
      border: 1px solid var(--color-steel-border-muted);
      border-radius: var(--border-radius-lg);
      padding: 12px 14px;
      margin-bottom: 16px;
      font-size: var(--font-size-sm);
      border-image: var(--frame-card);
    }
    .sync-row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      align-items: baseline;
      margin-bottom: 6px;
    }
    .sync-method {
      font-weight: 700;
      color: var(--color-text-header);
    }
    .sync-method.omr {
      color: var(--color-status-ok);
    }
    .sync-method.trial {
      color: var(--color-warning, #e0a84a);
    }
    .card {
      background: var(--color-charcoal-raised);
      border: 1px solid var(--color-steel-border-muted);
      border-radius: var(--border-radius-lg);
      padding: 16px;
      margin-bottom: 16px;
      border-image: var(--frame-card);
    }
    .addr {
      word-break: break-all;
      font-family: var(--font-family-mono);
      font-size: var(--font-size-sm);
      color: var(--color-accent-muted);
    }
    img {
      width: 160px;
      height: 160px;
      margin-top: 12px;
      border-radius: 8px;
      background: white;
      padding: 8px;
    }
    button {
      margin-top: 10px;
      background: var(--fill-accent);
      color: var(--color-on-accent);
      border: var(--frame-border);
      border-image: var(--frame-accent);
      border-radius: var(--border-radius-md);
      padding: 10px 16px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      margin-inline-end: 8px;
    }
    button:disabled {
      opacity: 0.6;
      cursor: default;
    }
    .actions {
      display: flex;
      gap: 12px;
      margin: 16px 0;
    }
    .actions button.outline {
      flex: 1;
      margin: 0;
      /* Match chat Channels/Direct FilterChip: 8px corners + translucent selected fill */
      background: var(--fill-hatch);
      color: var(--color-text-header);
      border: 1px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
      border-image: var(--frame-accent);
      border-radius: var(--border-radius-md, 8px);
      padding: 12px 14px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.02em;
    }
    .actions button.outline:disabled {
      color: color-mix(in srgb, var(--color-text-header) 40%, transparent);
      border-color: color-mix(in srgb, var(--color-accent) 35%, transparent);
      cursor: default;
    }
    .tx {
      padding: 10px 0;
      border-bottom: 1px solid var(--color-steel-border-muted);
      font-size: var(--font-size-sm);
      border-image: var(--rule-bottom);
    }
    .tx-head {
      display: flex;
      justify-content: space-between;
      gap: 12px;
    }
    .tx-net {
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .err {
      color: var(--color-dangerous);
    }
    .warn {
      color: var(--color-warning);
      font-size: var(--font-size-sm);
      margin-bottom: 12px;
    }
    .omr-halt-card {
      margin-top: 10px;
      padding: 12px;
      border-radius: var(--border-radius-md);
      background: var(--color-dangerous-banner-bg);
      color: var(--color-dangerous-banner-fg);
      border: var(--frame-border);
      border-image: var(--frame-danger);
      font-size: var(--font-size-sm);
    }
    .omr-halt-title {
      font-weight: 700;
      margin-bottom: 4px;
    }
    .info-notice {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: var(--border-radius-md);
      background: var(--color-callout-fill);
      color: var(--color-callout-on);
      border: 1px solid var(--color-status-info);
      font-size: var(--font-size-xs);
    }
    .token {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 6px 0;
      font-size: var(--font-size-sm);
      flex-wrap: wrap;
    }
    .token-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;
    }
    .token-header h3 {
      margin: 0;
    }
    button.small {
      margin-top: 0;
      padding: 6px 10px;
      font-size: var(--font-size-xs);
    }
    button.secondary {
      background: var(--color-secondary-fill);
      color: var(--color-text-header);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
    }
    button.danger {
      background: var(--color-dangerous-banner-bg);
      color: var(--color-dangerous-banner-fg);
      border-image: var(--frame-danger);
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: var(--font-size-xs);
      border: 1px solid var(--color-steel-border);
      color: var(--color-text-muted);
    }
    .badge.frozen {
      color: var(--color-warning);
      border-color: var(--color-warning);
    }
    .inline-form {
      margin-top: 10px;
      padding: 12px;
      border-radius: var(--border-radius-md);
      background: var(--color-elevated);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
    }
    .inline-form label {
      display: block;
      margin-top: 8px;
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .inline-form input {
      width: 100%;
      box-sizing: border-box;
      margin-top: 4px;
      padding: 8px 10px;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      background: var(--color-charcoal-deep);
      color: var(--color-text-header);
      font-family: inherit;
      border-image: var(--frame);
    }
    .inline-form input:focus {
      border-image: var(--frame-accent);
    }
    .ok {
      color: var(--color-accent-muted);
      font-size: var(--font-size-sm);
      word-break: break-all;
    }
  `;

  async connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
    window.addEventListener("nighthawk-sync-updated", this.onShellSync);
    const unlisten = await api.onReorg((e) => {
      this.reorgMsg = e.summaryMessage;
    });
    if (!this.isConnected) {
      unlisten();
      return;
    }
    this.unlistenReorg = unlisten;
    await this.reload();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unlistenReorg?.();
    this.unlistenReorg = undefined;
    window.removeEventListener("nh-locale-changed", this.onLocale);
    window.removeEventListener("nighthawk-sync-updated", this.onShellSync);
  }

  /** The method sticks from the last good cycle; only a live session is green. */
  private lwdLive(snap: LightSyncState): boolean {
    return isLightSyncLive(snap);
  }

  private methodClass(snap: LightSyncState): string {
    if (!this.lwdLive(snap)) return "trial";
    const m = snap.syncMethod.toLowerCase();
    if (m.includes("unifomr") || m.includes("omr")) return "omr";
    if (m.includes("trial")) return "trial";
    return "";
  }

  private methodLabel(snap: LightSyncState): string {
    return formatLightSyncMethod(snap);
  }

  private progressPct(snap: LightSyncState): number {
    if (!snap.chainTip || snap.chainTip <= 0) return 0;
    return Math.min(100, Math.round((snap.scannedHeight / snap.chainTip) * 100));
  }

  private applySync(snap: LightSyncState) {
    this.syncDetail = snap;
    this.sync = formatLightSyncBanner(snap);
    this.dispatchEvent(
      new CustomEvent("sync-update", {
        detail: this.sync,
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** In the background, a message on screen stays and a failed read is tried again. */
  private async reload(background = false) {
    if (background && this.reloading) return;
    if (!background) this.error = "";
    this.reloading = true;
    try {
      this.balance = parseAtomicDecimal(await api.walletBalance()) ?? 0n;
      this.address = await api.walletAddress();
      const snap = await api.walletLightSync();
      this.applySync(snap);
      const listed = await api.walletListTxs();
      this.shownHeight = snap.scannedHeight;
      const previous = this.txSeen;
      this.txSeen = new Set(listed.map((tx) => tx.txHash));
      if (previous) {
        const freshReceives = listed.filter(
          (tx) => !previous.has(tx.txHash) && tx.isSent === false,
        );
        if (freshReceives.length === 1) playNighthawkSound("receive");
      }
      this.txs = listed;
      try {
        this.tokens = await api.listTokenBalances();
      } catch {
        if (!background) this.tokens = [];
      }
      try {
        this.mintAuthorities = await api.listMintAuthorities();
      } catch {
        if (!background) this.mintAuthorities = [];
      }
      const extras: Record<string, { memo?: string; recipient?: string }> = {};
      for (const t of this.txs.slice(0, 20)) {
        if (isNoticeTxHash(t.txHash)) continue;
        const [memo, recipient] = await Promise.all([
          api.transactionPaymentMemo(t.txHash).catch(() => null),
          api.transactionRecipient(t.txHash).catch(() => null),
        ]);
        if (memo || recipient) {
          extras[t.txHash] = {
            memo: memo ?? undefined,
            recipient: recipient ?? undefined,
          };
        }
      }
      this.txExtra = extras;
      this.qr = await QRCode.toDataURL(this.address, { margin: 1, width: 160 });
    } catch (e: any) {
      if (!background) this.error = formatInvokeError(e);
    } finally {
      this.reloading = false;
    }
  }

  private async refresh() {
    this.error = "";
    this.refreshing = true;
    try {
      await api.walletRefresh();
      await this.reload();
    } catch (e: unknown) {
      const refreshErr = formatInvokeError(e);
      try {
        await this.reload();
      } catch {
        /* reload sets this.error */
      }
      if (!this.error) {
        this.error = refreshErr;
      }
    } finally {
      this.refreshing = false;
    }
  }

  private async copy() {
    try {
      await navigator.clipboard.writeText(this.address);
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async switchToTrialDecryption() {
    if (this.switchingToTrial) return;
    this.error = "";
    this.switchingToTrial = true;
    try {
      await api.setUnifomrV4Enabled(false);
      await this.reload();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.switchingToTrial = false;
    }
  }

  private openTransfer(tab: "request" | "receive" | "send") {
    this.dispatchEvent(
      new CustomEvent("open-transfer", {
        detail: tab,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private reorgBanner() {
    if (!this.reorgMsg) return null;
    return html`<p class="warn">
      ${t("wallet.reorg_prefix")} ${this.reorgMsg}
      <button @click=${() => (this.reorgMsg = "")}>${t("common.close")}</button>
    </p>`;
  }

  private async generateToken() {
    this.error = "";
    this.tokenMessage = "";
    this.tokenBusy = true;
    try {
      const id = await api.tokenGenerate(this.newTokenAlias.trim() || undefined);
      this.tokenMessage = t("wallet.token_generated", { id });
      this.newTokenAlias = "";
      this.showGenerateToken = false;
      this.mintAuthorities = await api.listMintAuthorities().catch(() => []);
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.tokenBusy = false;
    }
  }

  private async mintToken() {
    if (!this.mintTargetTokenId) return;
    if (parseDrkAtomic(this.mintAmount, MAX_TOKEN_ATOMIC) === null) {
      this.error = t("wallet.invalid_mint_amount");
      return;
    }
    const recipient = (this.mintRecipient || this.address).trim();
    if (!addressLooksValid(recipient)) {
      this.error = t("wallet.recipient_required");
      return;
    }
    this.error = "";
    this.tokenMessage = "";
    this.tokenBusy = true;
    try {
      const tx = await api.tokenMint({
        tokenId: this.mintTargetTokenId,
        amount: this.mintAmount.trim(),
        recipientAddress: recipient,
      });
      this.tokenMessage = t("wallet.token_minted", { tx });
      this.mintTargetTokenId = "";
      this.mintAmount = "";
      this.mintRecipient = "";
      await this.reload();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.tokenBusy = false;
    }
  }

  private async freezeToken(tokenId: string, label: string) {
    if (!(await askConfirm({ message: t("wallet.confirm_freeze", { label }), action: t("wallet.freeze"), danger: true }))) {
      return;
    }
    this.error = "";
    this.tokenMessage = "";
    this.tokenBusy = true;
    try {
      const tx = await api.tokenFreeze(tokenId);
      this.tokenMessage = t("wallet.token_frozen", { tx });
      await this.reload();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.tokenBusy = false;
    }
  }

  render() {
    void this.localeTick;
    const drk = formatDrkAtomic(this.balance);
    const snap = this.syncDetail;
    const pct = snap ? this.progressPct(snap) : 0;
    const showWave = snap
      ? !snap.protoVersionMismatch &&
        (snap.status === "Connecting" ||
          snap.status === "Syncing" ||
          snap.status === "Retrying" ||
          (this.lwdLive(snap) && (!spendReady(snap) || pct < 100)))
      : !this.error;
    // One template for the wave in both the pre-snapshot "Connecting…" state and the snapshot
    // card, at the same position inside one container, so Lit keeps the same element across the
    // hand-off and the startup flight does not start over.
    const wave = showWave
      ? html`<flow-sync-wave
          .active=${true}
          .heightKnown=${snap !== null}
          .scannedHeight=${snap ? snap.scannedHeight : 0}
          .unifomr=${snap ? snap.syncMethod.toLowerCase().includes("unifomr") : false}
          .statusMessage=${snap ? snap.statusMessage || snap.syncTypeMessage || "" : ""}
        ></flow-sync-wave>`
      : null;
    return html`
      ${this.reorgBanner()}
      ${this.view === "summary"
        ? html`
      <div
        class="balance ${this.discreet ? "discreet" : ""}"
        aria-hidden=${this.discreet ? "true" : "false"}
      >${drk} DRK</div>
      ${snap || !this.error
        ? html`<div class=${snap ? "sync-card" : "sync-pending"}>
            ${snap
              ? html`<div class="sync-row">
                  <span class="sync-method ${this.methodClass(snap)}"
                    >${this.methodLabel(snap)}</span
                  >
                  <span class="sub" style="margin:0"
                    >${snap.scannedHeight} / ${snap.chainTip} (${pct}%)</span
                  >
                </div>`
              : null}
            ${wave}
            ${snap
              ? html`<div class="sub" style="margin:0">
                    ${snap.statusMessage || snap.syncTypeMessage || "—"}
                    · ${snap.omrAvailable ? t("wallet.omr_available") : t("wallet.omr_unavailable")}
                    ${isLightSyncLive(snap) && !spendReady(snap) ? ` · ${t("send.wait_error")}` : ""}
                  </div>
                  ${isOmrOverflow(snap)
                    ? (() => {
                        const overflowHeight = snap.omrOverflowHeight ?? snap.scannedHeight;
                        return html`<div class="omr-halt-card" role="alert">
                          <div class="omr-halt-title">
                            ${t("wallet.omr_overflow_title", { height: overflowHeight })}
                          </div>
                          <div>
                            ${t("wallet.omr_overflow_body", { height: overflowHeight })}
                          </div>
                          <button
                            ?disabled=${this.switchingToTrial}
                            @click=${this.switchToTrialDecryption}
                          >
                            ${t("wallet.omr_overflow_action")}
                          </button>
                        </div>`;
                      })()
                    : isOmrHalted(snap)
                      ? html`<div class="warn" style="margin-top:8px;margin-bottom:0" role="alert">
                          ${snap.fallbackUserMessage}
                          <div>
                            <button
                              ?disabled=${this.switchingToTrial}
                              @click=${this.switchToTrialDecryption}
                            >
                              ${t("wallet.omr_overflow_action")}
                            </button>
                          </div>
                        </div>`
                      : snap.fallbackUserMessage
                        ? html`<div class="warn" style="margin-top:8px;margin-bottom:0">
                            ${snap.fallbackUserMessage}
                          </div>`
                        : null}
                  ${snap.clueKeyStatus === "DirectoryFull"
                    ? html`<div class="info-notice" role="status">
                        ${t("wallet.omr_directory_full")}
                      </div>`
                    : snap.clueKeyStatus === "Failed"
                      ? html`<div class="sub" style="margin-top:8px;margin-bottom:0">
                          ${t("wallet.omr_clue_key_failed")}
                        </div>`
                      : null}
                  ${snap.protoVersionMismatch
                    ? html`<div class="warn" style="margin-top:8px;margin-bottom:0;color:var(--color-status-warn)">
                        ⚠️ ${t("wallet.proto_mismatch")}
                      </div>`
                    : null}`
              : html`<!-- No snapshot yet: the wallet is still connecting. Startup flight, one caption. -->
                  <div class="sub">${this.sync || t("wallet.connecting")}</div>`}
          </div>`
        : html`<div class="sub">${this.sync || t("wallet.syncing")}</div>`}
      <div class="actions">
        <button
          class="outline"
          ?disabled=${!(snap ? spendReady(snap) : false)}
          @click=${() => this.openTransfer("send")}
        >
          ${t("nav.send")}
        </button>
        <button class="outline" @click=${() => this.openTransfer("receive")}>
          ${t("nav.receive")}
        </button>
        <button class="outline" @click=${() => this.openTransfer("request")}>
          ${t("nav.request")}
        </button>
      </div>
      <div class="card">
        <div class="addr">${this.address}</div>
        ${this.qr ? html`<img src=${this.qr} alt=${t("wallet.qr_alt")} />` : null}
        <div>
          <button @click=${this.copy}>${t("wallet.copy_address")}</button>
          <button ?disabled=${this.refreshing} @click=${this.refresh}>
            ${this.refreshing ? t("common.refreshing") : t("common.refresh")}
          </button>
        </div>
      </div>
            `
        : null}
      ${this.view === "tokens"
        ? html`
      <div class="card">
        <div class="token-header">
          <h3>${t("wallet.tokens_and_minting")}</h3>
          <button
            class="secondary small"
            ?disabled=${this.tokenBusy}
            @click=${() => {
              this.showGenerateToken = !this.showGenerateToken;
              this.error = "";
            }}
          >
            ${this.showGenerateToken ? t("common.close") : t("wallet.generate_token")}
          </button>
        </div>
        ${this.showGenerateToken
          ? html`
              <div class="inline-form">
                <label>${t("wallet.alias_optional")}</label>
                <input
                  placeholder=${t("wallet.alias_placeholder")}
                  .value=${this.newTokenAlias}
                  @input=${(e: Event) =>
                    (this.newTokenAlias = (e.target as HTMLInputElement).value)}
                />
                <div style="margin-top: 10px">
                  <button
                    class="small"
                    ?disabled=${this.tokenBusy}
                    @click=${this.generateToken}
                  >
                    ${this.tokenBusy
                      ? t("wallet.generating")
                      : t("wallet.create_mint_authority")}
                  </button>
                </div>
              </div>
            `
          : null}
        ${this.tokens.length
          ? html`
              ${this.tokens.map(
                (tok) => html`
                  <div class="token">
                    <span>${tok.displayLabel || `${tok.tokenId.slice(0, 16)}…`}</span>
                    <span
                      class=${this.discreet ? "discreet" : ""}
                      aria-hidden=${this.discreet ? "true" : "false"}
                      >${formatDrkAtomic(parseAtomicDecimal(tok.balanceAtomic) ?? 0n)}</span
                    >
                  </div>
                `,
              )}
            `
          : html`<div class="sub">${t("wallet.no_custom_tokens")}</div>`}
        ${this.mintAuthorities.length
          ? html`
              <div style="margin-top: 12px">
                <div class="sub" style="margin-bottom: 6px">
                  ${t("wallet.mint_authorities")}
                </div>
                ${this.mintAuthorities.map((a) => {
                  const display = a.alias || `${a.tokenId.slice(0, 14)}…`;
                  const isMinting = this.mintTargetTokenId === a.tokenId;
                  return html`
                    <div class="token">
                      <span>
                        <strong>${display}</strong>
                        <span class="badge ${a.frozen ? "frozen" : ""}"
                          >${a.frozen ? t("wallet.frozen") : t("wallet.mintable")}</span
                        >
                      </span>
                      <span>
                        <button
                          class="small"
                          ?disabled=${a.frozen || this.tokenBusy || !(snap ? spendReady(snap) : false)}
                          @click=${() => {
                            this.mintTargetTokenId = isMinting ? "" : a.tokenId;
                            this.mintRecipient = this.address;
                            this.mintAmount = "";
                          }}
                        >
                          ${isMinting ? t("common.cancel") : t("wallet.mint")}
                        </button>
                        <button
                          class="danger small"
                          ?disabled=${a.frozen || this.tokenBusy || !(snap ? spendReady(snap) : false)}
                          @click=${() => this.freezeToken(a.tokenId, display)}
                        >
                          ${t("wallet.freeze")}
                        </button>
                      </span>
                    </div>
                    ${isMinting
                      ? html`
                          <div class="inline-form">
                            <label>${t("wallet.amount_to_mint")}</label>
                            <input
                              placeholder=${t("wallet.mint_amount_placeholder")}
                              .value=${this.mintAmount}
                              @input=${(e: Event) =>
                                (this.mintAmount = (e.target as HTMLInputElement).value)}
                            />
                            <label>${t("wallet.recipient_address")}</label>
                            <input
                              .value=${this.mintRecipient}
                              @input=${(e: Event) =>
                                (this.mintRecipient = (e.target as HTMLInputElement).value)}
                            />
                            <div style="margin-top: 10px">
                              <button
                                class="small"
                                ?disabled=${this.tokenBusy}
                                @click=${this.mintToken}
                              >
                                ${this.tokenBusy
                                  ? t("wallet.minting")
                                  : t("wallet.confirm_mint")}
                              </button>
                            </div>
                          </div>
                        `
                      : null}
                  `;
                })}
              </div>
            `
          : null}
        ${this.tokenMessage ? html`<p class="ok">${this.tokenMessage}</p>` : null}
      </div>
            `
        : null}
      ${this.view === "transactions"
        ? html`
      <h3>${t("wallet.recent_activity")}</h3>
      ${this.txs.length === 0
        ? html`<p class="sub">${t("wallet.no_transactions")}</p>`
        : this.txs.map((tx) => {
            const x = this.txExtra[tx.txHash];
            return html`
              <div class="tx">
                <div class="tx-head">
                  <span>${tx.summary || (isNoticeTxHash(tx.txHash) ? t("chat.payment_notice_incoming") : `${tx.txHash.slice(0, 16)}…`)}</span>
                  ${this.discreet || !formatNetDrk(tx.netAtomic)
                    ? null
                    : html`<span class="tx-net">${formatNetDrk(tx.netAtomic)}</span>`}
                </div>
                <div class="sub">
                  ${[formatTxTime(tx.timestamp, getLocale()), tx.height >= 0 ? `h${tx.height}` : "", isFailedSend(tx) ? t("chat.phase_failed") : tx.status]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
                ${x?.memo
                  ? html`<div class="sub">${t("wallet.memo_prefix")} ${x.memo}</div>`
                  : null}
                ${x?.recipient
                  ? html`<div class="sub">${t("wallet.to_prefix")} ${x.recipient}</div>`
                  : null}
              </div>
            `;
          })}
            `
        : null}
      ${this.error ? html`<p class="err">${this.error}</p>` : null}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "wallet-screen": WalletScreen;
  }
}
