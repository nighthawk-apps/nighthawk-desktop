import { LitElement, html, css } from "lit";
import { customElement, state } from "lit/decorators.js";
import { askConfirm } from "../lib/confirm";
import { recoverMaybeMissedNotice as recoverMaybeMissedWithConfirm } from "../lib/maybe-missed-recovery";
import {
  api,
  formatInvokeError,
  type ChatMessage,
  type DmKeypair,
  type LightSyncState,
  type PaymentNotice,
} from "../lib/api";
import "./flow-sync-wave";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { ChatOutbox } from "../lib/chat-outbox";
import { prepareInlineChatRequest } from "../lib/chat-request";
import {
  CHAT_REQUEST_DIALOG_TITLE_ID,
  CHAT_REQUEST_DIALOG_FOCUSABLE,
  chatRequestDialogDismissesOnKey,
  chatRequestDialogTabTarget,
} from "../lib/chat-request-dialog";
import { t } from "../i18n";
import { playNighthawkSound } from "../lib/sounds";
import {
  bumpDmUnread,
  clearDmUnread,
  contactSupportsWalletFrames,
  isSignedContactCard,
  parseNighthawkContactInput,
  type DmContact,
} from "../lib/dm-contacts";
import {
  decideFud,
  fudOffersEnabled,
  hasFud,
  isOwnNick,
  lexChat,
  loadDeliveredIds,
  saveDeliveredIds,
  splitMessageTarget,
  threadIsEncrypted,
  parseFud,
  peerNickIndex,
  queueFud,
} from "../lib/chat-chrome";
import {
  DEFAULT_PUBLIC_CHANNELS,
  DEFAULT_SELECTED_CHANNEL,
} from "../lib/chat-defaults";
import {
  canEmitChatReceipt,
  CHAT_RECEIPT_EVENT,
  findInvoice,
  formatNoticeAmount,
  isClueKeyFrame,
  isOnlyPayment,
  isPaymentNoticeFrame,
  isReservedWalletFrame,
  isClearnetHttp,
  parseReceipt,
  stageChatPayContext,
  type ChatReceiptDetail,
} from "../lib/chat-wallet";
import {
  MAX_PAYMENT_MEMO_BYTES,
  truncateUtf8Bytes,
  utf8ByteLength,
} from "../lib/payment-uri";

const CHANNELS: string[] = [...DEFAULT_PUBLIC_CHANNELS];
/** Event-id prefix blackhawk gives every copy of an acknowledged DM. */
const ACKED_EVENT_PREFIX = "nhmsg:";

/** Canonical thread key: lowercased `#channel` for public rooms, exact-case nick for DMs. */
function chanKey(channel: string): string {
  const t = channel.trim();
  return t.startsWith("#") ? t.toLowerCase() : t;
}

function sameChannel(a: string, b: string): boolean {
  return chanKey(a) === chanKey(b);
}

@customElement("chat-screen")
export class ChatScreen extends LitElement {
  @state() private channel: string = DEFAULT_SELECTED_CHANNEL;
  @state() private channelsList: string[] = [...CHANNELS];
  @state() private status = "stopped";
  @state() private messages: ChatMessage[] = [];
  @state() private draft = "";
  @state() private error = "";
  @state() private dmKeys: DmKeypair | null = null;
  @state() private peerPublic = "";
  @state() private dmMode = false;
  @state() private decryptedHint = "";
  @state() private toastMessage = "";
  @state() private nick = "";
  @state() private dmContacts: DmContact[] = [];
  @state() private dmContactLabel = "";
  @state() private autoReconnect = true;
  @state() private showRequestModal = false;
  @state() private requestAmount = "";
  @state() private requestMemo = "";
  @state() private requestError = "";
  @state() private localeTick = 0;
  @state() private paymentNotices: Record<
    string,
    { state: "ok"; notice: PaymentNotice } | { state: "error" }
  > = {};
  private noticePending = new Set<string>();
  private lastNoticeRefreshHeight = -1;
  private lastNoticeRefreshStatus = "";
  private unlistenReorg?: UnlistenFn;
  private onLocale = () => {
    this.localeTick++;
  };
  /** The control that opened the request dialog, so focus can go back to it. */
  private requestModalOpener: HTMLElement | null = null;
  /** Close the payment-request dialog on Escape, even if focus is outside it. */
  private onRequestModalKey = (e: KeyboardEvent) => {
    if (!this.showRequestModal) return;
    if (e.key === "Tab") {
      // Focus left the dialog (for example after a click on the overlay): bring it back.
      const path = e.composedPath();
      const modal = this.shadowRoot?.querySelector(".req-modal");
      if (modal && !path.includes(modal)) {
        e.preventDefault();
        this.trapRequestModalTab(e.shiftKey, null);
      }
      return;
    }
    if (!chatRequestDialogDismissesOnKey(e.key)) return;
    e.preventDefault();
    this.showRequestModal = false;
  };
  /** Keep Tab and Shift+Tab cycling through the request dialog's controls. */
  private trapRequestModalTab(shift: boolean, focused: EventTarget | null) {
    const modal = this.shadowRoot?.querySelector<HTMLElement>(".req-modal");
    if (!modal) return;
    const items = Array.from(
      modal.querySelectorAll<HTMLElement>(CHAT_REQUEST_DIALOG_FOCUSABLE),
    );
    const active = (focused as HTMLElement | null) ?? (this.shadowRoot?.activeElement as HTMLElement | null);
    const index = active ? items.indexOf(active) : -1;
    const target = chatRequestDialogTabTarget(items.length, index, shift);
    if (target === null) return;
    if (target < 0) modal.focus();
    else items[target]?.focus();
  }
  private onRequestModalTab = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const items = Array.from(
      (e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(CHAT_REQUEST_DIALOG_FOCUSABLE),
    );
    const active = this.shadowRoot?.activeElement ?? null;
    const index = active ? items.indexOf(active as HTMLElement) : -1;
    if (chatRequestDialogTabTarget(items.length, index, e.shiftKey) === null) return;
    e.preventDefault();
    this.trapRequestModalTab(e.shiftKey, active);
  };
  private onSyncUpdated = (e: Event) => {
    const snap = (e as CustomEvent<LightSyncState>).detail;
    if (!snap) return;
    const heightMoved = snap.scannedHeight !== this.lastNoticeRefreshHeight;
    const becameSynced = snap.status === "Synced" && this.lastNoticeRefreshStatus !== "Synced";
    if (!heightMoved && !becameSynced) return;
    this.lastNoticeRefreshHeight = snap.scannedHeight;
    this.lastNoticeRefreshStatus = snap.status;
    this.refreshPendingPaymentNotices();
  };
  /** Per-channel history (oldest → newest), like mobile channelMessages. */
  private channelMessages: Record<string, ChatMessage[]> = {};
  /** Per-channel unread counts, like mobile Channel.unreadCount. */
  @state() private unreadCounts: Record<string, number> = {};
  private static readonly MAX_SEEN_EVENT_IDS = 5000;
  private seenEventIds = new Set<string>();
  /** Every DAG event taken in, across channels; drives the sync wave so it never
   * jumps on a channel switch or stalls at the 500-message per-channel cap. */
  @state() private ingestedEvents = 0;
  private unlisten?: UnlistenFn;
  private unlistenCall?: UnlistenFn;
  private unlistenDelivered?: UnlistenFn;
  private unlistenDeliveryFailed?: UnlistenFn;
  /** Delivery ids contacts acknowledged; ids are random, so they may persist. */
  @state() private deliveredIds = loadDeliveredIds();
  @state() private undeliveredIds = new Set<string>();
  private toastTimer?: number;
  private touchTimer?: number;
  private statusPoll?: number;
  private prevMessageCount = 0;
  private reconnectTimer?: number;
  private wasConnected = false;
  private reconnectAttempts = 0;
  /** Milliseconds spent in `waiting_for_peers` before offering clearnet. */
  private peerWaitMs = 0;
  /** User may click through to clearnet. Never set by a timer alone. */
  @state() private offerClearnet = false;
  @state() private contactCardUri = "";
  @state() private contactNhid = "";
  /** Chat runs on clearnet for this session although saved prefs pick Nym/Tor. */
  @state() private sessionDirect = false;
  private directFallbackRunning = false;
  @state() private startDepth = 0;
  /** Messages held until DarkIRC reports connected, matching the mobile outbox. */
  private outbox = new ChatOutbox();
  /** Public channels left with /leave. The daemon still delivers them. */
  private leftChannels = new Set<string>();
  private onChatReceipt = (e: Event) => {
    const detail = (e as CustomEvent<ChatReceiptDetail>).detail;
    if (detail) void this.postPaymentReceipt(detail);
  };

  private static phaseLabel(phase: string): string {
    switch (phase) {
      case "starting":
        return t("chat.phase_starting");
      case "waiting_for_peers":
        return t("chat.phase_waiting_for_peers");
      case "static_sync":
        return t("chat.phase_static_sync");
      case "syncing_dag":
        return t("chat.phase_syncing_dag");
      case "loading_history":
        return t("chat.phase_loading_history");
      case "connected":
      case "running":
        return t("chat.phase_connected");
      case "stopping":
        return t("chat.phase_stopping");
      case "failed":
        return t("chat.phase_failed");
      case "not_running":
      case "stopped":
      default:
        return t("chat.phase_stopped");
    }
  }

  /** Phases where the event graph is still arriving, before chat is usable. */
  private static isDagSyncPhase(phase: string): boolean {
    return (
      phase === "starting" ||
      phase === "waiting_for_peers" ||
      phase === "static_sync" ||
      phase === "syncing_dag" ||
      phase === "loading_history"
    );
  }

  private static phaseClass(phase: string): string {
    switch (phase) {
      case "connected":
      case "running":
        return "ok";
      case "failed":
        return "bad";
      case "stopped":
      case "not_running":
        return "";
      default:
        return "busy";
    }
  }

  /** Delivered / not delivered for DMs a Nighthawk contact acknowledges. */
  private deliveryMark(eventId: string) {
    if (!eventId.startsWith(ACKED_EVENT_PREFIX)) return null;
    const id = eventId.slice(ACKED_EVENT_PREFIX.length);
    if (this.deliveredIds.has(id)) {
      return html`<span class="delivery ok">${t("chat.delivered")}</span>`;
    }
    if (this.undeliveredIds.has(id)) {
      return html`<span class="delivery bad">${t("chat.not_delivered")}</span>`;
    }
    return html`<span class="delivery">${t("chat.awaiting_delivery")}</span>`;
  }

  private chatReady(): boolean {
    return this.status === "connected" || this.status === "running";
  }

  /** Send now, or keep the wire text until DarkIRC is connected. */
  private async deliverChat(channel: string, wire: string): Promise<boolean> {
    if (!this.chatReady()) {
      this.outbox.push(channel, wire);
      this.error = t("chat.queued_until_connected");
      return false;
    }
    await api.chatSend(channel, wire);
    return true;
  }

  private async flushOutbox() {
    if (this.outbox.size === 0) return;
    const failed = await this.outbox.flush(
      async (item) => {
        await api.chatSend(item.channel, item.wire);
        if (item.wire.trim().startsWith("drk:")) {
          const contact = this.dmContacts.find((c) => sameChannel(c.label.trim(), item.channel));
          if (contact && contactSupportsWalletFrames(contact)) {
            const addr = (await api.walletAddress().catch(() => "")).trim();
            if (addr) {
              await api.shareClueKey(contact.label, addr).catch(() => {});
            }
          }
        }
      },
      () => this.chatReady(),
    );
    for (const { item, error } of failed) {
      this.pushSystem(
        `${t("chat.not_delivered")}: ${item.wire} (${formatInvokeError(error)})`,
        item.channel,
      );
    }
    if (this.outbox.size === 0 && this.error === t("chat.queued_until_connected")) {
      this.error = "";
    }
  }

  private noteChatStatus(next: string) {
    const prev = this.status;
    this.status = next;
    const live = next === "connected" || next === "running";
    const was = prev === "connected" || prev === "running";
    if (live && !was) playNighthawkSound("connected");
  }

  private isTerminalPhase(phase: string): boolean {
    return (
      phase === "stopped" ||
      phase === "not_running" ||
      phase === "connected" ||
      phase === "failed"
    );
  }

  private stopStatusPoll() {
    if (this.statusPoll) {
      window.clearInterval(this.statusPoll);
      this.statusPoll = undefined;
    }
  }

  private startStatusPoll() {
    this.stopStatusPoll();
    this.statusPoll = window.setInterval(async () => {
      try {
        const next = await api.chatStatus();
        this.noteChatStatus(next);
        if (next === "connected" || next === "running") {
          this.wasConnected = true;
          this.reconnectAttempts = 0;
          this.peerWaitMs = 0;
          this.offerClearnet = false;
          // A failed check must not hide the clearnet notice.
          this.sessionDirect = await api.chatSessionIsDirect().catch(() => this.sessionDirect);
          void this.flushOutbox();
        } else if (next === "waiting_for_peers") {
          this.peerWaitMs += 500;
          if (this.peerWaitMs >= 25_000 && !this.offerClearnet && !this.sessionDirect) {
            const prefs = await api.getPrefs().catch(() => null);
            if (prefs?.useNym && !prefs.disableDirectConnection) {
              this.offerClearnet = true;
            }
          }
        } else {
          this.peerWaitMs = 0;
        }
        // After a successful session, daemon death → schedule reconnect.
        // (Do not treat waiting_for_peers as fatal — that is normal DAG sync.)
        // `start` reports its own failure: "stopped" is normal while it opens Nym or Tor.
        if (
          this.autoReconnect &&
          this.wasConnected &&
          this.startDepth === 0 &&
          (next === "failed" || next === "not_running" || next === "stopped")
        ) {
          this.scheduleReconnect();
        }
        if ((next === "stopped" || next === "not_running") && this.startDepth === 0) {
          this.stopStatusPoll();
        }
      } catch {
        /* ignore transient poll errors */
      }
    }, 500);
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    if (this.reconnectAttempts >= 5) {
      // The status poll goes on, so without this it would report the same thing twice a second.
      this.wasConnected = false;
      this.reconnectAttempts = 0;
      this.pushSystem(t("chat.reconnect_gave_up"));
      return;
    }
    const delay = Math.min(15_000, 2000 * 2 ** this.reconnectAttempts);
    this.reconnectAttempts += 1;
    this.pushSystem(
      t("chat.reconnect_retrying", { seconds: Math.round(delay / 1000) }),
    );
    this.reconnectTimer = window.setTimeout(async () => {
      this.reconnectTimer = undefined;
      try {
        await api.chatStop().catch(() => undefined);
        await this.start();
      } catch {
        this.scheduleReconnect();
      }
    }, delay);
  }

  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      padding: 12px 16px;
      box-sizing: border-box;
      min-height: 0;
      font-family: var(--font-family-base);
      font-size: var(--font-size-sm);
      line-height: 1.45;
    }
    :host([hidden]) {
      display: none;
    }
    .top {
      display: flex;
      gap: 8px;
      align-items: center;
      margin-bottom: 10px;
      flex-wrap: wrap;
      flex-shrink: 0;
    }
    flow-sync-wave {
      display: block;
      width: 100%;
      margin: 0 0 8px;
    }
    .chrome-actions {
      display: flex;
      align-items: center;
      margin-left: auto;
      gap: 0;
    }
    .chrome-actions button.icon {
      width: 40px;
      height: 40px;
      padding: 0;
      margin: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border: 1px solid transparent;
      color: var(--color-chat-selection-bright, var(--color-text-header));
      cursor: pointer;
      font-size: 1.15rem;
      line-height: 1;
      border-radius: var(--border-radius-md);
      border-image: none;
    }
    .chrome-actions button.icon:hover {
      background: var(--color-elevated);
      border-color: var(--color-steel-border);
    }
    select,
    button,
    input {
      font-family: inherit;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
      background: var(--color-elevated);
      color: var(--color-text-header);
      padding: 8px 10px;
    }
    select {
      border-color: var(--color-chat-selection-bright, var(--color-steel-border));
      background: var(--fill-chat);
      color: var(--color-chat-selection-on, var(--color-text-header));
      border-image: var(--frame-chat);
    }
    select:focus {
      outline: 2px solid var(--color-chat-selection-bright, var(--color-accent));
      outline-offset: 1px;
    }
    input:focus {
      border-image: var(--frame-accent);
    }
    input[type="checkbox"] {
      accent-color: var(--control-accent);
    }
    button.primary {
      background: var(--fill-accent);
      color: var(--color-on-accent);
      border: var(--frame-border);
      border-image: var(--frame-accent);
      font-weight: 600;
      cursor: pointer;
    }
    .msgs {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      background: var(--color-ink-panel);
      border-radius: var(--border-radius-md);
      padding: 4px 2px;
      font-size: var(--font-size-sm);
      line-height: 1.5;
      text-align: left;
      user-select: text;
      -webkit-user-select: text;
      display: flex;
      flex-direction: column;
      align-items: stretch;
    }
    .msgs.blank {
      background: var(--art-empty, none);
      background-color: var(--color-ink-panel);
    }
    /* Pin the thread to the bottom of the pane (mobile-style). */
    .msgs-inner {
      margin-top: auto;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 2px;
      width: 100%;
    }
    .m {
      display: grid;
      grid-template-columns: 8.5ch minmax(0, 1fr) 4.5ch;
      column-gap: 4px;
      row-gap: 0;
      margin: 0;
      padding: 1px 0;
      border-radius: 4px;
      text-align: left;
      user-select: text;
      -webkit-user-select: text;
      cursor: pointer;
      transition: background 0.15s ease;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .m:hover {
      background: var(--color-row-hover);
    }
    .m.mine .content {
      color: var(--color-text-header);
    }
    .m.peer .content {
      color: var(--color-text-body);
    }
    .m.encrypted {
      padding: 6px 8px;
      margin: 2px 0;
    }
    .m.encrypted.mine {
      background: var(--color-accent-subtle-container);
    }
    .m.encrypted.peer {
      background: var(--color-charcoal-raised);
    }
    .m.encrypted:hover {
      background: var(--color-elevated);
    }
    .m.system .nick {
      color: var(--color-text-muted);
    }
    .m .content {
      grid-column: 2;
      grid-row: 1;
      text-align: left;
      min-width: 0;
      user-select: text;
      -webkit-user-select: text;
      color: var(--color-text-body);
      font-family: var(--font-family-chat);
      font-size: 16px;
      font-weight: 400;
      line-height: 23px;
      letter-spacing: 0;
    }
    .m .fud-hint {
      grid-column: 2;
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .m .pay-card {
      grid-column: 2;
      margin-top: 6px;
      padding: 10px 12px;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      background: var(--color-charcoal-raised);
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-width: 360px;
      border-image: var(--frame-accent);
    }
    .m .pay-card .pay-title {
      font-weight: 600;
      color: var(--color-text-header);
    }
    .m .pay-card .pay-tx {
      font-family: var(--font-family-mono);
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
      word-break: break-all;
    }
    .m .pay-card.muted {
      border-color: var(--color-steel-border-muted);
      border-image: var(--frame);
      color: var(--color-text-muted);
    }
    .m .pay-card .notice-status {
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .m .pay-card .notice-status.verified {
      color: var(--color-status-ok);
      font-weight: 600;
    }
    .m .pay-card .notice-status.warn {
      color: var(--color-warning);
    }
    .m .pay-card details.pay-details {
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .m .pay-card details.pay-details summary {
      cursor: pointer;
    }
    .m .pay-card button {
      align-self: flex-start;
      padding: 6px 14px;
      font-size: var(--font-size-xs);
    }
    .req-modal-overlay {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.7);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 120;
      padding: 16px;
    }
    .req-modal {
      background: var(--color-charcoal-raised);
      border: 1px solid var(--color-steel-border);
      border-radius: var(--border-radius-lg);
      padding: 20px;
      max-width: 420px;
      width: 100%;
      box-sizing: border-box;
      border-image: var(--frame-card);
    }
    .req-modal h3 {
      margin: 0 0 12px;
      color: var(--color-text-header);
    }
    .req-modal label {
      display: block;
      margin-top: 10px;
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .req-modal input {
      width: 100%;
      box-sizing: border-box;
      margin-top: 4px;
    }
    .req-modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 16px;
    }
    .nick-slot {
      grid-column: 1;
      grid-row: 1;
      align-self: start;
      min-width: 0;
      max-width: 100%;
      font-family: var(--font-family-mono);
      font-weight: 600;
      font-size: 13px;
      line-height: 18px;
    }
    .m .delivery {
      grid-column: 3;
      grid-row: 2;
      justify-self: end;
      font-family: var(--font-family-mono);
      font-size: 11px;
      line-height: 14px;
      color: var(--color-text-muted);
      white-space: nowrap;
    }
    .m .delivery.ok {
      color: var(--color-status-ok);
    }
    .m .delivery.bad {
      color: var(--color-dangerous);
    }
    .m .time {
      grid-column: 3;
      grid-row: 1;
      justify-self: end;
      align-self: start;
      font-family: var(--font-family-mono);
      font-size: 11px;
      line-height: 18px;
      color: var(--color-text-muted);
      white-space: nowrap;
      text-align: end;
    }
    .nick {
      display: block;
      max-width: 100%;
      font-family: var(--font-family-mono);
      font-weight: 600;
      font-size: 13px;
      line-height: 18px;
      text-align: start;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      user-select: text;
      -webkit-user-select: text;
    }
    .nick.own {
      color: var(--color-accent);
    }
    .nick.h0 { color: var(--chat-nick-0); }
    .nick.h1 { color: var(--chat-nick-1); }
    .nick.h2 { color: var(--chat-nick-2); }
    .nick.h3 { color: var(--chat-nick-3); }
    .nick.h4 { color: var(--chat-nick-4); }
    .nick.h5 { color: var(--chat-nick-5); }
    .nick.h6 { color: var(--chat-nick-6); }
    .nick.h7 { color: var(--chat-nick-7); }
    a.chat-link {
      color: var(--color-accent-muted);
      text-decoration: underline;
    }
    .chat-fud {
      color: var(--color-text-muted);
    }
    .composer {
      display: flex;
      gap: 8px;
      margin-top: 10px;
      flex-shrink: 0;
    }
    .composer input {
      flex: 1;
      font-family: var(--font-family-chat);
      font-size: 16px;
      font-weight: 400;
      line-height: 23px;
      letter-spacing: 0;
    }
    .status {
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .conn-status {
      margin-left: 4px;
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
      min-width: 9rem;
      white-space: nowrap;
    }
    .conn-status.busy {
      color: var(--color-accent-muted, var(--color-accent));
    }
    .conn-status.ok {
      color: var(--color-status-ok);
      font-weight: 600;
    }
    .conn-status.bad {
      color: var(--color-dangerous);
      font-weight: 600;
    }
    .err {
      color: var(--color-dangerous);
      font-size: var(--font-size-sm);
      flex-shrink: 0;
    }
    .dm {
      margin-top: 8px;
      margin-bottom: 8px;
      padding: 10px;
      background: var(--color-charcoal-raised);
      border-radius: var(--border-radius-md);
      font-size: var(--font-size-xs);
      flex-shrink: 0;
      /* Whatever is open here, the messages keep the larger part. */
      max-height: 45%;
      overflow-y: auto;
    }
    .dm code {
      word-break: break-all;
      color: var(--color-accent-muted);
    }
    .toast {
      position: fixed;
      bottom: 60px;
      right: 20px;
      background: var(--color-accent);
      color: var(--color-on-accent);
      padding: 8px 14px;
      border-radius: var(--border-radius-md);
      font-size: var(--font-size-xs);
      font-weight: 600;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
      z-index: 1000;
    }
    .nick-chip {
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
      margin-left: auto;
    }
    .contacts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .dm summary {
      margin-top: 8px;
      cursor: pointer;
    }
    .dm details .contact {
      margin-top: 6px;
    }
    .dm .one-line {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .contact {
      display: flex;
      gap: 8px;
      align-items: center;
      font-size: var(--font-size-xs);
    }
    .contact button {
      padding: 4px 8px;
      font-size: var(--font-size-xs);
    }
    .badge {
      background: var(--color-chat-selection-bright, var(--color-accent));
      color: var(--color-chat-selection-on, var(--color-on-accent));
      border-radius: 999px;
      padding: 0 6px;
      font-weight: 700;
    }
    .contact.selected,
    .contact:has(button:focus) {
      background: var(--color-chat-selection, rgba(107, 26, 107, 0.45));
      border-radius: var(--border-radius-md);
      padding: 4px 6px;
    }
  `;

  async connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
    window.addEventListener("keydown", this.onRequestModalKey);
    this.status = await api.chatStatus();
    if (
      this.status !== "stopped" &&
      this.status !== "not_running" &&
      this.status !== "failed"
    ) {
      this.startStatusPoll();
    }
    try {
      this.nick = await api.getChatNick();
    } catch {
      this.nick = "";
    }
    try {
      this.dmKeys = await api.dmLoadKeypair();
      await this.refreshContactCard();
    } catch {
      this.dmKeys = null;
      this.contactCardUri = "";
      this.contactNhid = "";
    }
    try {
      this.dmContacts = await api.dmContactsList();
    } catch {
      this.dmContacts = [];
    }
    await this.restorePrivateMessages();
    window.addEventListener(CHAT_RECEIPT_EVENT, this.onChatReceipt);
    window.addEventListener("nighthawk-sync-updated", this.onSyncUpdated);
    this.unlistenReorg = await api.onReorg(() => {
      this.refreshAllPaymentNotices();
    });
    this.unlisten = await api.onChatMessage(async (m) => {
      await this.ingestMessage(m);
    });
    this.unlistenDelivered = await api.onChatDelivered(({ messageId }) => {
      const next = new Set(this.deliveredIds).add(messageId);
      this.deliveredIds = saveDeliveredIds(next);
    });
    this.unlistenDeliveryFailed = await api.onChatDeliveryFailed(({ messageId }) => {
      this.undeliveredIds = new Set(this.undeliveredIds).add(messageId);
    });
    this.unlistenCall = await api.onChatCallUnsupported(({ channel, nick }) => {
      this.showToast(t("chat.call_unsupported", { name: nick || channel }));
    });
    this.loadChannel(this.channel);
  }

  /** The network cannot give private messages back after a restart, so the app keeps them. */
  private async restorePrivateMessages() {
    try {
      for (const m of await api.dmHistory()) {
        if (isClueKeyFrame(m.message)) continue;
        const key = chanKey(m.channel);
        const seenKey = m.eventId.startsWith(ACKED_EVENT_PREFIX)
          ? `${key.toLowerCase()}\0${m.eventId}`
          : `${key}\0${m.eventId}`;
        if (this.seenEventIds.has(seenKey)) continue;
        this.seenEventIds.add(seenKey);
        this.channelMessages[key] = [...(this.channelMessages[key] ?? []), m];
        if (!this.channelsList.some((c) => sameChannel(c, key))) {
          this.channelsList = [...this.channelsList, key];
        }
        if (isPaymentNoticeFrame(m.message)) {
          void this.resolvePaymentNotice(m.message);
        }
      }
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async resolvePaymentNotice(message: string) {
    if (this.noticePending.has(message)) return;
    this.noticePending.add(message);
    try {
      const notice = await api.paymentNotice(message);
      this.paymentNotices = {
        ...this.paymentNotices,
        [message]: { state: "ok", notice },
      };
    } catch {
      this.paymentNotices = {
        ...this.paymentNotices,
        [message]: { state: "error" },
      };
    } finally {
      this.noticePending.delete(message);
    }
  }

  private refreshPendingPaymentNotices() {
    const targets = new Set<string>();
    for (const [msg, entry] of Object.entries(this.paymentNotices)) {
      if (
        entry.state === "error" ||
        entry.notice.status === "Sent" ||
        entry.notice.status === "Pending" ||
        entry.notice.status === "MaybeMissed"
      ) {
        targets.add(msg);
      }
    }
    for (const m of this.messages) {
      if (isPaymentNoticeFrame(m.message) && !(m.message in this.paymentNotices)) {
        targets.add(m.message);
      }
    }
    for (const msg of targets) {
      void this.resolvePaymentNotice(msg);
    }
  }

  private refreshAllPaymentNotices() {
    const targets = new Set<string>(Object.keys(this.paymentNotices));
    for (const m of this.messages) {
      if (isPaymentNoticeFrame(m.message)) {
        targets.add(m.message);
      }
    }
    for (const msg of targets) {
      void this.resolvePaymentNotice(msg);
    }
  }

  private async recoverMaybeMissedNotice() {
    this.error = "";
    try {
      const result = await recoverMaybeMissedWithConfirm({
        confirmSwitch: () =>
          askConfirm({
            message: t("wallet.omr_rescan_confirm"),
            action: t("wallet.omr_overflow_action"),
          }),
        disableUnifomrV4: () => api.setUnifomrV4Enabled(false),
        rescan: () => api.walletRescan(),
      });
      if (result === "cancelled") return;
      this.showToast(t("wallet.omr_overflow_action"));
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  /** `/clear` and `/leave` in a private chat also forget what the app keeps of it. */
  private async forgetThread(channel: string) {
    delete this.channelMessages[chanKey(channel)];
    if (channel.startsWith("#")) return;
    try {
      await api.dmHistoryClear(channel);
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  /** The picker: a contact opens the encrypted chat, a #channel the public one. */
  private openThread(name: string) {
    const contact = this.dmContacts.find((c) => sameChannel(c.label.trim(), name));
    if (contact && !name.startsWith("#")) void this.selectContact(contact);
    else this.switchChannel(name);
  }

  private setDmMode(on: boolean) {
    this.dmMode = on;
    // Never leave a private chat open under the label "Public channel".
    if (!on && !this.channel.startsWith("#")) {
      this.switchChannel(
        this.channelsList.find((c) => c.startsWith("#")) ?? DEFAULT_SELECTED_CHANNEL,
      );
    }
  }

  private async ingestMessage(m: ChatMessage) {
    if (isClueKeyFrame(m.message)) return;
    const key = chanKey(m.channel);
    const seenKey = m.eventId.startsWith(ACKED_EVENT_PREFIX)
      ? `${key.toLowerCase()}\0${m.eventId}`
      : `${key}\0${m.eventId}`;
    if (this.seenEventIds.has(seenKey)) return;
    this.seenEventIds.add(seenKey);
    this.ingestedEvents += 1;
    if (this.seenEventIds.size > ChatScreen.MAX_SEEN_EVENT_IDS) {
      const oldest = this.seenEventIds.values().next().value;
      if (oldest !== undefined) this.seenEventIds.delete(oldest);
    }
    if (isPaymentNoticeFrame(m.message)) {
      void this.resolvePaymentNotice(m.message);
    }

    // The daemon already saltbox-decrypts nick DMs before this event.
    // Decrypting again would show the inner ciphertext.
    const display = m;
    if (this.leftChannels.has(key)) return;
    let prior = this.channelMessages[key] ?? [];
    if (m.isOutgoing || isOwnNick(m.nick, this.nick)) {
      const optIdx = prior.findIndex(
        (item) => item.eventId.startsWith("local-") && item.message === display.message,
      );
      if (optIdx !== -1) {
        prior = [...prior.slice(0, optIdx), ...prior.slice(optIdx + 1)];
      }
    }
    this.channelMessages[key] = [...prior, display].slice(-500);
    const age = Date.now() - m.timestamp;
    if (
      !m.isOutgoing &&
      !isOwnNick(m.nick, this.nick) &&
      m.nick.toLowerCase() !== "system" &&
      m.timestamp > 0 &&
      age >= 0 &&
      age <= 90_000
    ) {
      playNighthawkSound("chat");
    }

    if (sameChannel(m.channel, this.channel)) {
      this.messages = this.channelMessages[key];
    } else {
      // Increment unread for non-active channels (matches mobile unreadCount).
      this.unreadCounts = {
        ...this.unreadCounts,
        [key]: (this.unreadCounts[key] ?? 0) + 1,
      };
      if (!this.channelsList.some((c) => sameChannel(c, key))) {
        // Auto-add unknown channels that receive traffic (e.g. /msg targets).
        this.channelsList = [...this.channelsList, key];
      }
      // A public message from someone named like a contact is not a direct message.
      const matchedContact = key.startsWith("#") ? undefined : this.dmContacts.find(
        (c) =>
          c.label.trim().toLowerCase() === key.toLowerCase() ||
          c.label.trim().toLowerCase() === m.nick.trim().toLowerCase(),
      );
      if (matchedContact && !m.isOutgoing) {
        this.dmContacts = bumpDmUnread(this.dmContacts, matchedContact.publicB58);
        void api
          .dmContactsBumpUnread(matchedContact.publicB58)
          .then((list) => {
            this.dmContacts = list;
          })
          .catch(() => undefined);
      }
    }
  }

  private persistActiveChannel() {
    this.channelMessages[chanKey(this.channel)] = this.messages;
  }

  private loadChannel(channel: string) {
    const key = chanKey(channel);
    this.channel = key;
    this.dmMode = !key.startsWith("#");
    this.messages = [...(this.channelMessages[key] ?? [])];
    this.prevMessageCount = -1; // force scroll after switch
    // Clear unread for the channel we're switching to.
    if ((this.unreadCounts[key] ?? 0) > 0) {
      this.unreadCounts = { ...this.unreadCounts, [key]: 0 };
    }
  }

  /** Failed → Retry; stopped / not running → Connect (one button, like mobile). */
  private get connectLabel(): string {
    return this.status === "failed" ? t("common.retry") : t("chat.connect");
  }

  private switchChannel(channel: string) {
    if (sameChannel(channel, this.channel)) return;
    this.persistActiveChannel();
    this.loadChannel(channel);
  }

  private pushSystem(message: string, channel = this.channel) {
    const m: ChatMessage = {
      eventId: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      channel,
      nick: "System",
      message,
      timestamp: Date.now(),
      isOutgoing: false,
    };
    const key = chanKey(channel);
    const prior = this.channelMessages[key] ?? [];
    this.channelMessages[key] = [...prior, m].slice(-500);
    if (sameChannel(channel, this.channel)) {
      this.messages = this.channelMessages[key];
    }
  }

  private scrollToBottom() {
    requestAnimationFrame(() => {
      const el = this.shadowRoot?.querySelector(".msgs") as HTMLElement | null;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  updated(changed: Map<string, unknown>) {
    // Only auto-scroll when the message list grows (not on every keystroke).
    if (this.messages.length !== this.prevMessageCount) {
      this.prevMessageCount = this.messages.length;
      this.scrollToBottom();
    }
    // A newly opened request dialog takes focus so Escape and typing stay inside it.
    if (changed.has("showRequestModal") && this.showRequestModal && !changed.get("showRequestModal")) {
      this.shadowRoot?.querySelector<HTMLElement>(".req-modal input, .req-modal")?.focus();
    }
    // Closing the request dialog returns focus to the control that opened it.
    if (changed.has("showRequestModal") && !this.showRequestModal && changed.get("showRequestModal")) {
      const opener = this.requestModalOpener;
      this.requestModalOpener = null;
      if (opener?.isConnected) opener.focus();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("nh-locale-changed", this.onLocale);
    window.removeEventListener("keydown", this.onRequestModalKey);
    window.removeEventListener(CHAT_RECEIPT_EVENT, this.onChatReceipt);
    window.removeEventListener("nighthawk-sync-updated", this.onSyncUpdated);
    this.unlisten?.();
    this.unlistenCall?.();
    this.unlistenDelivered?.();
    this.unlistenDeliveryFailed?.();
    this.unlistenReorg?.();
    this.unlistenReorg = undefined;
    this.stopStatusPoll();
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    if (this.touchTimer) window.clearTimeout(this.touchTimer);
  }

  private async queueOffer(text: string) {
    const spanned = lexChat(text).find((span) => span.kind === "fud");
    const uri =
      (spanned?.kind === "fud" ? parseFud(spanned.value) : null) ?? parseFud(text);
    let privateTransport = false;
    try {
      const prefs = await api.getPrefs();
      // Saved prefs still say Nym during a clearnet fallback; use the live transport.
      const direct = await api.chatSessionIsDirect();
      privateTransport = Boolean(prefs.useTor || prefs.useNym) && !direct;
    } catch {
      privateTransport = false;
    }
    switch (decideFud(fudOffersEnabled(), privateTransport, uri)) {
      case "allowed":
        if (uri) {
          queueFud(uri);
          this.showToast(
            t("chat.fud_queued", { name: uri.fileName ?? uri.infoHash }),
          );
        }
        break;
      case "disabled":
        this.showToast(t("chat.fud_disabled"));
        break;
      case "needsPrivateTransport":
        this.showToast(t("chat.fud_needs_tor"));
        break;
      case "invalid":
        this.showToast(t("chat.fud_invalid"));
        break;
    }
  }

  /** The toast says it is copied, so it waits until that is true. */
  private async copyText(text: string, toast: string) {
    try {
      await navigator.clipboard.writeText(text);
      this.showToast(toast);
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private copyMessage(text: string) {
    void this.copyText(text, t("chat.copied_toast"));
  }

  private renderChatBody(text: string) {
    return lexChat(text).map((span) => {
      switch (span.kind) {
        case "url":
          return html`<button
            type="button"
            class="chat-link"
            style="background:none;border:none;padding:0;font:inherit;cursor:pointer;"
            @click=${(e: Event) => this.onChatLink(e, span.value)}
          >${span.value}</button>`;
        case "fud":
          return html`<span class="chat-fud">${span.value}</span>`;
        default:
          return html`${span.value}`;
      }
    });
  }

  private async onChatLink(e: Event, url: string) {
    if (!isClearnetHttp(url)) return;
    e.preventDefault();
    const open = await askConfirm({ message: t("chat.confirm_clearnet_link"), action: t("dao.continue") });
    if (open) {
      try {
        await api.openExternalUrl(url);
      } catch (err: unknown) {
        this.error = formatInvokeError(err);
      }
    }
  }

  private payInvoice(raw: string) {
    const dmMode = !this.channel.trim().startsWith("#") && this.dmMode;
    const contact = dmMode
      ? this.dmContacts.find((c) => sameChannel(c.label.trim(), this.channel))
      : undefined;
    stageChatPayContext({
      raw,
      channel: this.channel,
      dmMode,
      peerPublic: dmMode && this.peerPublic.trim() ? this.peerPublic.trim() : undefined,
      receiptId: `r-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      supportsWalletFrames: contactSupportsWalletFrames(contact),
    });
    this.dispatchEvent(
      new CustomEvent("open-transfer", {
        detail: "send",
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async postPaymentReceipt(detail: ChatReceiptDetail) {
    if (!canEmitChatReceipt(detail.context)) return;
    const targetChannel = detail.context!.channel.trim();
    const key = chanKey(targetChannel);
    const nick = this.nick || (await api.getChatNick().catch(() => "")) || "me";
    // Nick threads are saltbox-encrypted by the daemon. A second JS layer
    // would hide the receipt from Android and iOS.
    const wireBody = detail.encoded;

    try {
      const optimistic: ChatMessage = {
        eventId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        channel: targetChannel,
        nick,
        message: detail.encoded,
        timestamp: Date.now(),
        isOutgoing: true,
      };
      const prior = this.channelMessages[key] ?? [];
      this.channelMessages[key] = [...prior, optimistic].slice(-500);
      if (sameChannel(targetChannel, this.channel)) {
        this.messages = this.channelMessages[key];
      }
      await this.deliverChat(targetChannel, wireBody);
    } catch (e: unknown) {
      this.pushSystem(
        t("chat.receipt_saved_locally", { error: formatInvokeError(e) }),
        targetChannel,
      );
    }
  }

  private openInlineRequest(e?: Event) {
    const clicked = e?.currentTarget;
    const active = this.shadowRoot?.activeElement;
    this.requestModalOpener =
      clicked instanceof HTMLElement
        ? clicked
        : active instanceof HTMLElement
          ? active
          : null;
    this.requestAmount = "";
    this.requestMemo = "";
    this.requestError = "";
    this.showRequestModal = true;
  }

  private async submitInlineRequest() {
    this.requestError = "";
    try {
      const address = (await api.walletAddress()).trim();
      const prepared = prepareInlineChatRequest({
        address,
        amount: this.requestAmount,
        memo: this.requestMemo,
      });
      if (!prepared.ok) {
        this.requestError =
          prepared.code === "invalid_amount"
            ? t("send.invalid_amount")
            : t("chat.wallet_address_not_ready");
        return;
      }
      const targetChannel = this.channel;
      const targetDmMode = this.dmMode;
      this.draft = prepared.uri;
      this.showRequestModal = false;
      const sent = await this.send();
      if (sent && threadIsEncrypted(targetDmMode, targetChannel)) {
        const contact = this.dmContacts.find((c) => sameChannel(c.label.trim(), targetChannel));
        if (contactSupportsWalletFrames(contact)) {
          try {
            await api.shareClueKey(contact!.label, address);
          } catch {
            /* non-fatal companion call */
          }
        }
      }
    } catch (e: unknown) {
      this.requestError = formatInvokeError(e);
    }
  }

  private showToast(msg: string) {
    this.toastMessage = msg;
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastMessage = "";
    }, 2000);
  }

  private handleTouchStart(text: string) {
    this.touchTimer = window.setTimeout(() => {
      this.copyMessage(text);
    }, 500);
  }

  private handleTouchEnd() {
    if (this.touchTimer) {
      window.clearTimeout(this.touchTimer);
      this.touchTimer = undefined;
    }
  }

  private async genDmKeys() {
    if (
      this.dmKeys &&
      !(await askConfirm({ message: t("chat.confirm_rotate_dm"), action: t("chat.rotate_dm_keys"), danger: true }))
    ) {
      return;
    }
    try {
      this.dmKeys = await api.dmGenerateKeypair();
      await this.refreshContactCard();
      this.error = "";
      this.showToast(this.dmKeys ? t("chat.dm_keys_ready") : "");
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  /**
   * `chat_status` returns DAG phase (`stopped` / `connected` / …), not the
   * coarse lifecycle string Android/iOS poll with `darkircStatus()`.
   */
  private isIdlePhase(phase: string) {
    return (
      phase === "not_running" ||
      phase === "stopped" ||
      phase === "failed"
    );
  }

  /** Wait until FFI reports idle so the next start is not rejected as "stopping". */
  private async awaitDaemonNotRunning(timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const s = await api.chatStatus().catch(() => "");
      if (this.isIdlePhase(s)) {
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  private async refreshContactCard() {
    if (!this.dmKeys) {
      this.contactCardUri = "";
      this.contactNhid = "";
      return;
    }
    try {
      const card = await api.dmMyContactCard(this.nick || null);
      this.contactCardUri = card.uri;
      this.contactNhid = card.nhid || "";
      if (card.publicB58 && this.dmKeys.publicB58 !== card.publicB58) {
        this.dmKeys = { publicB58: card.publicB58 };
      }
    } catch {
      this.contactCardUri = "";
      this.contactNhid = "";
    }
  }

  private copyContactCard() {
    if (!this.contactCardUri) return;
    void this.copyText(this.contactCardUri, t("chat.contact_card_copied"));
  }

  private copyNighthawkId() {
    if (!this.contactNhid) return;
    void this.copyText(this.contactNhid, t("chat.nighthawk_id_copied"));
  }

  /**
   * Nym's SOCKS proxy can be up while mixnet DNS never reaches the darkirc
   * seeds. Clearnet is only for an explicit "Continue without Nym" click.
   * Saved preferences stay Nym.
   */
  private async continueWithoutNym() {
    if (this.directFallbackRunning || this.sessionDirect) return;
    const prefs = await api.getPrefs().catch(() => null);
    if (!prefs?.useNym || prefs.disableDirectConnection) {
      this.offerClearnet = false;
      return;
    }
    this.directFallbackRunning = true;
    try {
      await api.chatRetryDirect();
      this.offerClearnet = false;
      this.peerWaitMs = 0;
      this.sessionDirect = true;
      this.noteChatStatus(await api.chatStatus());
      this.startStatusPoll();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.directFallbackRunning = false;
    }
  }

  private async start() {
    this.startDepth += 1;
    try {
      await this.startSession();
    } finally {
      this.startDepth = Math.max(0, this.startDepth - 1);
    }
  }

  private async startSession() {
    this.error = "";
    this.peerWaitMs = 0;
    this.offerClearnet = false;
    this.sessionDirect = false;
    // Stop any live/failed session (phase may be `connected` or a DAG-sync
    // name, not `running`), then drain like iOS `restartForChat`.
    const cur = await api.chatStatus().catch(() => this.status);
    if (cur === "failed" || !this.isIdlePhase(cur)) {
      await api.chatStop().catch(() => undefined);
    }
    await this.awaitDaemonNotRunning();
    this.status = "starting";
    this.startStatusPoll();
    try {
      await api.chatStart();
      this.noteChatStatus(await api.chatStatus());
      if (!this.isTerminalPhase(this.status) || this.status === "connected") {
        this.startStatusPoll();
      }
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      this.status = await api.chatStatus().catch(() => "failed");
      if (this.autoReconnect && this.wasConnected) {
        this.scheduleReconnect();
      } else {
        this.stopStatusPoll();
      }
    }
  }

  private async saveContact() {
    let parsed;
    try {
      parsed = parseNighthawkContactInput(this.peerPublic);
    } catch (e: unknown) {
      this.error = e instanceof Error ? e.message : formatInvokeError(e);
      return;
    }
    if (isSignedContactCard(this.peerPublic)) {
      try {
        const card = await api.dmContactCardVerify(this.peerPublic);
        if (!card) {
          this.error = t("chat.enter_peer_key");
          return;
        }
        parsed = {
          publicB58: card.publicB58,
          label: card.nick ?? undefined,
          ratchetCapable: card.pqPublicB64 != null,
        };
      } catch (e: unknown) {
        this.error = formatInvokeError(e);
        return;
      }
    }
    const peerPk = parsed.publicB58.trim();
    if (!peerPk) {
      this.error = t("chat.enter_peer_key");
      return;
    }
    // The backend names a contact without a label: as before, or as on the card.
    const label = this.dmContactLabel.trim();
    try {
      // Send the whole signed card, so the backend verifies it again and stores its
      // ML-KEM key; a raw key or legacy URI is sent as typed.
      const input = isSignedContactCard(this.peerPublic) ? this.peerPublic.trim() : peerPk;
      const before = this.dmContacts;
      this.dmContacts = await api.dmContactsUpsert(label, input);
      for (const c of this.dmContacts) {
        const known = before.find((b) => b.id === c.id);
        const old = known?.label.trim();
        // What waits was written to the holder of the old key.
        if (old && known?.publicB58 !== c.publicB58) this.outbox.moveChannel(old, null);
        if (old && old !== c.label.trim()) this.renameThread(old, c.label.trim());
      }
      this.dmContactLabel = "";
      this.error = "";
      this.showToast(t("chat.dm_contact_saved"));
      const saved = this.dmContacts.find((c) => c.publicB58 === peerPk);
      if (saved) {
        await this.selectContact(saved);
      }
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async selectContact(c: DmContact) {
    this.peerPublic = c.publicB58;
    this.dmMode = true;
    const label = c.label.trim();
    if (label && !label.startsWith("#")) {
      if (!this.channelsList.some((ch) => sameChannel(ch, label))) {
        this.channelsList = [...this.channelsList, label];
      }
      this.switchChannel(label);
    }
    if (c.unread > 0) {
      this.dmContacts = clearDmUnread(this.dmContacts, c.publicB58);
      try {
        await api.dmContactsClearUnread(c.publicB58);
      } catch {
        /* ignore */
      }
    }
  }

  private renameThread(old: string, name: string) {
    this.outbox.moveChannel(old, name);
    const oldKeys = Object.keys(this.channelMessages).filter((k) => sameChannel(k, old));
    const moved = oldKeys.flatMap((k) => this.channelMessages[k] ?? []);
    const targetKey = chanKey(name);
    for (const k of oldKeys) delete this.channelMessages[k];
    this.channelMessages[targetKey] = [...(this.channelMessages[targetKey] ?? []), ...moved].map(
      (m) => ({
        ...m,
        channel: name,
        nick: sameChannel(m.nick, old) ? name : m.nick,
      }),
    );
    const unreadKeys = Object.keys(this.unreadCounts).filter((k) => sameChannel(k, old));
    let unreadTotal = this.unreadCounts[targetKey] ?? 0;
    for (const k of unreadKeys) {
      if (k !== targetKey) {
        unreadTotal += this.unreadCounts[k] ?? 0;
        delete this.unreadCounts[k];
      }
    }
    if (unreadTotal > 0) this.unreadCounts[targetKey] = unreadTotal;
    this.channelsList = this.channelsList.map((c) => (sameChannel(c, old) ? name : c));
    if (sameChannel(this.channel, old)) this.loadChannel(name);
  }

  private async deleteContact(id: string) {
    const removed = this.dmContacts.find((c) => c.id === id);
    const label = removed?.label.trim();
    const message = t("chat.confirm_remove_contact", { label: label || id });
    if (!(await askConfirm({ message, action: t("common.remove"), danger: true }))) return;
    try {
      this.dmContacts = await api.dmContactsRemove(id);
      if (removed?.publicB58 && this.peerPublic.trim() === removed.publicB58) {
        this.peerPublic = "";
      }
      if (label) {
        // The messages went with the contact.
        this.outbox.moveChannel(label, null);
        if (sameChannel(label, this.channel)) this.setDmMode(false);
        for (const k of Object.keys(this.channelMessages).filter((k) => sameChannel(k, label))) {
          delete this.channelMessages[k];
        }
        for (const k of Object.keys(this.unreadCounts).filter((k) => sameChannel(k, label))) {
          delete this.unreadCounts[k];
        }
        this.channelsList = this.channelsList.filter((c) => !sameChannel(c, label));
      }
      this.error = "";
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async stop() {
    this.wasConnected = false;
    this.reconnectAttempts = 0;
    this.offerClearnet = false;
    this.sessionDirect = false;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.status = "stopping";
    this.startStatusPoll();
    try {
      await api.chatStop();
    } finally {
      this.status = await api.chatStatus().catch(() => "stopped");
      if (this.status === "stopped" || this.status === "not_running") {
        this.stopStatusPoll();
      }
    }
  }

  private async send(): Promise<boolean> {
    if (!this.draft.trim()) return false;
    const text = this.draft.trim();
    this.draft = "";
    this.error = "";

    if (isReservedWalletFrame(text)) {
      this.draft = text;
      this.error = t("chat.reserved_wallet_frame");
      return false;
    }

    if (text.startsWith("/")) {
      const parts = text.split(/\s+/);
      const cmd = parts[0].toLowerCase();
      const arg = text.substring(parts[0].length).trim();

      switch (cmd) {
        case "/nick": {
          if (!arg) {
            this.pushSystem(t("chat.cmd_nick_usage"));
            return false;
          }
          try {
            await api.setChatNick(arg);
            this.nick = await api.getChatNick();
            await this.refreshContactCard();
            this.pushSystem(t("chat.cmd_nick_set", { nick: this.nick }));
          } catch (e: unknown) {
            const msg = formatInvokeError(e);
            this.error = msg;
            this.pushSystem(msg);
          }
          return false;
        }
        case "/join": {
          if (!arg) {
            this.pushSystem(t("chat.cmd_join_usage"));
            return false;
          }
          const normalized = arg.startsWith("#") ? arg : `#${arg}`;
          const targetChan = chanKey(normalized);
          this.leftChannels.delete(targetChan);
          if (!this.channelsList.some((c) => sameChannel(c, targetChan))) {
            this.channelsList = [...this.channelsList, targetChan];
          }
          this.switchChannel(targetChan);
          this.pushSystem(t("chat.cmd_joined", { channel: targetChan }), targetChan);
          return false;
        }
        case "/part":
        case "/leave": {
          const leaving = this.channel;
          await this.forgetThread(leaving);
          if (leaving.startsWith("#")) this.leftChannels.add(chanKey(leaving));
          this.channelsList = this.channelsList.filter(
            (c) => !sameChannel(c, leaving),
          );
          if (this.channelsList.length === 0) {
            this.channelsList = [DEFAULT_SELECTED_CHANNEL];
            this.leftChannels.delete(chanKey(DEFAULT_SELECTED_CHANNEL));
          }
          this.loadChannel(this.channelsList[0]);
          this.pushSystem(t("chat.cmd_left", { channel: leaving }));
          return false;
        }
        case "/clear": {
          await this.forgetThread(this.channel);
          this.messages = [];
          return false;
        }
        case "/me": {
          if (!arg) {
            this.pushSystem(t("chat.cmd_me_usage"));
            return false;
          }
          try {
            const nick = this.nick || (await api.getChatNick());
            const actionText = `* ${nick} ${arg}`;
            this.pushOptimistic(nick, actionText);
            await this.deliverChat(this.channel, actionText);
            return true;
          } catch (e: unknown) {
            this.error = formatInvokeError(e);
            return false;
          }
        }
        case "/msg": {
          const labels = this.dmContacts.map((c) => c.label.trim());
          const { target: name, text: msgContent } = splitMessageTarget(arg, labels);
          if (!msgContent) {
            this.pushSystem(t("chat.cmd_msg_usage"));
            return false;
          }
          if (isReservedWalletFrame(msgContent)) {
            this.draft = text;
            this.error = t("chat.reserved_wallet_frame");
            return false;
          }
          const target =
            labels.find((l) => l.toLowerCase() === name.toLowerCase()) ?? name;
          if (!target.startsWith("#") && !labels.includes(target)) {
            this.draft = text;
            this.error = t("chat.dm_select_contact_first");
            return false;
          }
          try {
            await this.deliverChat(target, msgContent);
            this.pushSystem(`→ ${target}: ${msgContent}`);
            return true;
          } catch (e: unknown) {
            this.error = formatInvokeError(e);
            return false;
          }
        }
        case "/whoami": {
          try {
            this.nick = await api.getChatNick();
            this.pushSystem(
              t("chat.cmd_whoami", {
                nick: this.nick || t("chat.cmd_whoami_unnamed"),
                channel: this.channel,
              }),
            );
          } catch (e: unknown) {
            this.error = formatInvokeError(e);
          }
          return false;
        }
        case "/channels":
        case "/list": {
          this.pushSystem(
            t("chat.cmd_channels", {
              channels: this.channelsList.join(", "),
              channel: this.channel,
            }),
          );
          return false;
        }
        case "/help": {
          this.pushSystem(t("chat.cmd_help"));
          return false;
        }
        default: {
          this.pushSystem(t("chat.cmd_unknown", { cmd }));
          return false;
        }
      }
    }

    try {
      if (this.dmMode && this.channel.trim().startsWith("#")) {
        this.draft = text;
        this.error = t("chat.dm_select_contact_first");
        return false;
      }
      if (threadIsEncrypted(this.dmMode, this.channel)) {
        if (!this.dmKeys || !this.peerPublic.trim()) {
          this.draft = text;
          this.error = t("chat.dm_generate_keys_first");
          return false;
        }
      }
      const nick = this.nick || (await api.getChatNick()) || "me";
      const channel = this.channel;
      const shown = this.pushOptimistic(nick, text);
      try {
        return await this.deliverChat(channel, text);
      } catch (e: unknown) {
        // It did not go out: take the bubble back and keep the text for another try.
        this.removeMessage(channel, shown);
        if (!this.draft) this.draft = text;
        throw e;
      }
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      return false;
    }
  }

  private removeMessage(channel: string, eventId: string) {
    const key = chanKey(channel);
    this.channelMessages[key] = (this.channelMessages[key] ?? []).filter(
      (m) => m.eventId !== eventId,
    );
    if (sameChannel(channel, this.channel)) this.messages = this.channelMessages[key];
  }

  /** Shows an outgoing line at once and returns its local id. */
  private pushOptimistic(nick: string, message: string): string {
    const m: ChatMessage = {
      eventId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      channel: this.channel,
      nick,
      message,
      timestamp: Date.now(),
      isOutgoing: true,
    };
    // Don't add to seenEventIds — network echo uses a different event id.
    const key = chanKey(this.channel);
    const prior = this.channelMessages[key] ?? [];
    this.channelMessages[key] = [...prior, m].slice(-500);
    this.messages = this.channelMessages[key];
    return m.eventId;
  }

  private openNewDm() {
    this.dmMode = true;
    this.showToast(t("chat.new_conversation_toast"));
  }

  private openRequest() {
    this.dispatchEvent(
      new CustomEvent("open-transfer", {
        detail: "request",
        bubbles: true,
        composed: true,
      }),
    );
  }

  private openNetworkInfo() {
    this.showToast(
      `${t("chat.network_toast", { status: ChatScreen.phaseLabel(this.status) })}${this.nick ? ` · @${this.nick}` : ""}`,
    );
  }

  private openChatSettings() {
    this.dispatchEvent(
      new CustomEvent("open-chat-settings", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private chatClock(timestamp: number): string {
    if (!timestamp) return "";
    const date = new Date(timestamp);
    const hour = String(date.getHours()).padStart(2, "0");
    const minute = String(date.getMinutes()).padStart(2, "0");
    return `${hour}:${minute}`;
  }

  private async shareClueKeyWithContact(c: DmContact) {
    if (!contactSupportsWalletFrames(c)) return;
    const ok = await askConfirm({
      message: t("chat.share_clue_key_note"),
      action: t("chat.share_clue_key"),
    });
    if (!ok) return;
    this.error = "";
    try {
      const address = (await api.walletAddress()).trim();
      if (!address) {
        this.error = t("chat.wallet_address_not_ready");
        return;
      }
      const queued = await api.shareClueKey(c.label, address);
      this.showToast(
        queued
          ? t("chat.share_clue_key_queued")
          : t("chat.share_clue_key_already_shared"),
      );
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private contactRow(c: DmContact) {
    const selected = c.publicB58 === this.peerPublic;
    return html`<div class="contact ${selected ? "selected" : ""}">
      <button class="primary" title=${c.publicB58} @click=${() => this.selectContact(c)}>
        ${c.label}
        ${c.unread > 0 ? html`<span class="badge">${c.unread}</span>` : null}
      </button>
      ${selected && contactSupportsWalletFrames(c)
        ? html`<button type="button" @click=${() => this.shareClueKeyWithContact(c)}>
            ${t("chat.share_clue_key")}
          </button>`
        : null}
      ${selected
        ? html`<button @click=${() => this.deleteContact(c.id)}>${t("common.remove")}</button>`
        : null}
    </div>`;
  }

  private renderPaymentNoticeCard(message: string) {
    const entry = this.paymentNotices[message];
    if (!entry) {
      if (!this.noticePending.has(message)) {
        void this.resolvePaymentNotice(message);
      }
      return html`<div class="pay-card muted">
        <div class="status">${t("common.loading")}</div>
      </div>`;
    }
    if (entry.state === "error") {
      return html`<div class="pay-card muted">
        <div class="pay-title">${t("chat.payment_notice_unreadable")}</div>
      </div>`;
    }
    const n = entry.notice;
    const title = n.isOutgoing
      ? t("chat.payment_notice_outgoing")
      : t("chat.payment_notice_incoming");
    const amount = formatNoticeAmount(n.valueAtomic, n.tokenId, n.tokenLabel);
    let statusText: string;
    let statusClass = "notice-status";
    switch (n.status) {
      case "Sent":
        statusText = t("chat.payment_notice_sent");
        break;
      case "Pending":
        statusText = t("chat.payment_notice_pending");
        break;
      case "MaybeMissed":
        statusText = t("chat.payment_notice_maybe_missed");
        statusClass = "notice-status warn";
        break;
      case "Verified":
        statusText = t("chat.payment_notice_verified", {
          height: n.verifiedHeight ?? 0,
        });
        statusClass = "notice-status verified";
        break;
      case "Expired":
        statusText = t("chat.payment_notice_expired");
        break;
    }
    return html`<div class="pay-card">
      <div class="pay-title">${title} · ${amount}</div>
      <div class=${statusClass}>${statusText}</div>
      ${n.status === "MaybeMissed"
        ? html`<button
            type="button"
            class="primary"
            @click=${(e: Event) => {
              e.stopPropagation();
              void this.recoverMaybeMissedNotice();
            }}
          >
            ${t("wallet.omr_overflow_action")}
          </button>`
        : null}
      <details
        class="pay-details"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <summary>${t("chat.payment_notice_claimed_tx")}</summary>
        <div class="pay-tx">${n.claimedTxHash}</div>
      </details>
    </div>`;
  }

  render() {
    void this.localeTick;
    return html`
      <div class="top">
        <select
          @change=${(e: Event) => {
            this.openThread((e.target as HTMLSelectElement).value);
          }}
        >
          ${this.channelsList.map((c) => {
            const badge = this.unreadCounts[chanKey(c)] ?? 0;
            return html`<option value=${c} .selected=${sameChannel(c, this.channel)}>${c}${badge > 0 ? ` (${badge})` : ""}</option>`;
          })}
        </select>
        <button class="primary" ?disabled=${this.startDepth > 0} @click=${this.start}>${this.connectLabel}</button>
        <button @click=${this.stop}>${t("common.stop")}</button>
        <span
          class="conn-status ${ChatScreen.phaseClass(this.status)}"
          title=${this.status}
        >
          ${ChatScreen.phaseLabel(this.status)}
          · ${threadIsEncrypted(this.dmMode, this.channel) ? t("chat.direct_e2e") : t("chat.public_channel")}
        </span>
        <label>
          <input
            type="checkbox"
            .checked=${this.dmMode}
            @change=${(e: Event) =>
              this.setDmMode((e.target as HTMLInputElement).checked)}
          />
          ${t("chat.e2e_dm")}
        </label>
        ${this.nick
          ? html`<span class="nick-chip" title=${t("chat.current_nick")}>@${this.nick}</span>`
          : null}
        <div class="chrome-actions" role="toolbar" aria-label=${t("chat.actions_aria")}>
          <button
            class="icon"
            title=${t("chat.new_conversation")}
            aria-label=${t("chat.new_conversation")}
            @click=${this.openNewDm}
          >
            +
          </button>
          <button
            class="icon"
            title=${t("nav.request")}
            aria-label=${t("nav.request")}
            @click=${this.openRequest}
          >
            ⎘
          </button>
          <button
            class="icon"
            title=${t("network.label")}
            aria-label=${t("network.label")}
            @click=${this.openNetworkInfo}
          >
            ℹ
          </button>
          <button
            class="icon"
            title=${t("chat.settings")}
            aria-label=${t("chat.settings")}
            @click=${this.openChatSettings}
          >
            ⚙
          </button>
        </div>
      </div>
      ${this.dmMode
        ? html`
            <div class="dm">
              ${this.dmContacts.length
                ? html`<div class="contacts">${this.dmContacts.map((c) => this.contactRow(c))}</div>`
                : html`<p class="status">${t("chat.no_dm_contacts")}</p>`}
              <details ?open=${!this.dmContacts.length}>
                <summary>${t("chat.save_contact")}</summary>
                <div class="contact">
                  <input
                    style="flex:2"
                    placeholder=${t("chat.peer_public_placeholder")}
                    .value=${this.peerPublic}
                    @input=${(e: Event) =>
                      (this.peerPublic = (e.target as HTMLInputElement).value)}
                  />
                  <input
                    style="flex:1"
                    placeholder=${t("chat.contact_label_placeholder")}
                    .value=${this.dmContactLabel}
                    @input=${(e: Event) =>
                      (this.dmContactLabel = (e.target as HTMLInputElement).value)}
                  />
                  <button class="primary" @click=${this.saveContact}>
                    ${t("chat.save_contact")}
                  </button>
                </div>
              </details>
              <details ?open=${!this.dmContacts.length}>
                <summary>${t("chat.your_contact_card").replace(/\s*[:：]\s*$/, "")}</summary>
                ${this.contactNhid
                  ? html`<div class="contact">
                      <span>${t("chat.nighthawk_id")}</span>
                      <code class="one-line">${this.contactNhid}</code>
                      <button type="button" class="primary" @click=${() => this.copyNighthawkId()}>
                        ${t("chat.copy_nighthawk_id")}
                      </button>
                    </div>`
                  : null}
                ${this.contactCardUri
                  ? html`<div class="contact">
                      <code class="one-line">${this.contactCardUri}</code>
                      <button type="button" class="primary" @click=${() => this.copyContactCard()}>
                        ${t("chat.copy_contact_card")}
                      </button>
                    </div>`
                  : null}
                <div class="contact">
                  ${this.dmKeys
                    ? html`<span>${t("chat.your_public_key")}</span>
                        <code class="one-line">${this.dmKeys.publicB58}</code>`
                    : null}
                  <button @click=${this.genDmKeys}>
                    ${this.dmKeys ? t("chat.rotate_dm_keys") : t("chat.generate_dm_keys")}
                  </button>
                </div>
              </details>
              ${this.decryptedHint
                ? html`<p class="status">${this.decryptedHint}</p>`
                : null}
            </div>
          `
        : null}
      <div class=${this.messages.length ? "msgs" : "msgs blank"}>
        <div class="msgs-inner">
          ${ChatScreen.isDagSyncPhase(this.status)
            ? html`<!-- Real progress only (history/DAG messages); startup flight until it moves. -->
                <flow-sync-wave
                  .active=${!this.hidden}
                  .scannedHeight=${this.ingestedEvents * 8}
                  .unifomr=${false}
                  .statusMessage=${ChatScreen.phaseLabel(this.status)}
                  .showRates=${false}
                ></flow-sync-wave>
                <p class="status">${ChatScreen.phaseLabel(this.status)}</p>`
            : null}
          ${this.messages.map((m) => {
            const own =
              typeof m.isOutgoing === "boolean"
                ? m.isOutgoing
                : isOwnNick(m.nick, this.nick);
            const nickClass =
              m.nick === "System" ? "nick" : own ? "nick own" : `nick h${peerNickIndex(m.nick)}`;
            return html`
              <div
                class="m ${m.nick === "System" ? "system" : own ? "mine" : "peer"} ${threadIsEncrypted(
                  this.dmMode,
                  this.channel,
                )
                  ? "encrypted"
                  : ""}"
                title=${t("chat.copy_hint")}
                @contextmenu=${(e: MouseEvent) => {
                  if (isPaymentNoticeFrame(m.message)) return;
                  e.preventDefault();
                  this.copyMessage(m.message);
                }}
                @touchstart=${() => {
                  if (!isPaymentNoticeFrame(m.message)) this.handleTouchStart(m.message);
                }}
                @touchend=${() => this.handleTouchEnd()}
                @touchcancel=${() => this.handleTouchEnd()}
              >
                <span class="nick-slot">
                  <span class=${nickClass}>&lt;${m.nick}&gt;</span>
                </span>
                <span class="content">${isOnlyPayment(m.message) ? null : this.renderChatBody(m.message)}</span>
                <span class="time">${this.chatClock(m.timestamp)}</span>
                ${own ? this.deliveryMark(m.eventId) : null}
                ${hasFud(m.message)
                  ? html`<button
                      class="fud-hint"
                      @click=${(e: Event) => {
                        e.stopPropagation();
                        this.queueOffer(m.message);
                      }}
                    >
                      ${t("chat.queue_file_offer")}
                    </button>`
                  : null}
                ${(() => {
                  const invoice = findInvoice(m.message);
                  if (!invoice) return null;
                  return html`<div class="pay-card">
                    <div class="pay-title">${t("chat.payment_request")}${invoice.amount ? html` · ${invoice.amount} DRK` : ""}</div>
                    ${invoice.memo ? html`<div class="status">${invoice.memo}</div>` : null}
                    ${own
                      ? null
                      : html`<button
                          class="primary"
                          @click=${(e: Event) => {
                            e.stopPropagation();
                            this.payInvoice(invoice.raw);
                          }}
                        >
                          ${t("chat.pay")}
                        </button>`}
                  </div>`;
                })()}
                ${isPaymentNoticeFrame(m.message)
                  ? this.renderPaymentNoticeCard(m.message)
                  : null}
                ${(() => {
                  const receipt = parseReceipt(m.message);
                  if (!receipt) return null;
                  return html`<div class="pay-card">
                    <div class="pay-title">${t(`chat.payment_${receipt.phase}`)} · ${receipt.amount} DRK</div>
                    <div class="status">${t("chat.receipt_unverified_badge")}</div>
                    ${receipt.txId ? html`<div class="pay-tx">${receipt.txId}</div>` : null}
                  </div>`;
                })()}
              </div>
            `;
          })}
        </div>
      </div>
      ${this.toastMessage
        ? html`<div class="toast">${this.toastMessage}</div>`
        : null}
      <div class="composer">
        <input
          placeholder=${threadIsEncrypted(this.dmMode, this.channel)
            ? t("chat.composer_encrypted")
            : t("chat.composer_public")}
          .value=${this.draft}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.send()}
          @input=${(e: Event) =>
            (this.draft = (e.target as HTMLInputElement).value)}
        />
        <button @click=${(e: Event) => this.openInlineRequest(e)}>${t("nav.request")}</button>
        <button class="primary" @click=${this.send}>${t("common.send")}</button>
      </div>
      ${this.sessionDirect
        ? html`<p class="err" role="status">${t("chat.direct_session_notice")}</p>`
        : null}
      ${this.offerClearnet && !this.sessionDirect
        ? html`<p class="err" role="status">
            ${t("chat.nym_dag_direct")}
            <button
              type="button"
              ?disabled=${this.directFallbackRunning}
              @click=${() => this.continueWithoutNym()}
            >
              ${t("chat.continue_without_nym")}
            </button>
          </p>`
        : null}
      ${this.error ? html`<p class="err">${this.error}</p>` : null}
      ${this.showRequestModal
        ? html`
            <div
              class="req-modal-overlay"
              @click=${(e: Event) => {
                if (e.target === e.currentTarget) this.showRequestModal = false;
              }}
            >
              <div
                class="req-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby=${CHAT_REQUEST_DIALOG_TITLE_ID}
                tabindex="-1"
                @keydown=${(e: KeyboardEvent) => {
                  this.onRequestModalTab(e);
                  if (!chatRequestDialogDismissesOnKey(e.key)) return;
                  e.stopPropagation();
                  this.showRequestModal = false;
                }}
              >
                <h3 id=${CHAT_REQUEST_DIALOG_TITLE_ID}>${t("chat.modal_request_title")}</h3>
                <label>${t("chat.modal_amount_label")}</label>
                <input
                  placeholder=${t("chat.modal_amount_placeholder")}
                  .value=${this.requestAmount}
                  @keydown=${(e: KeyboardEvent) =>
                    e.key === "Enter" && this.submitInlineRequest()}
                  @input=${(e: Event) =>
                    (this.requestAmount = (e.target as HTMLInputElement).value)}
                />
                <label>
                  ${t("send.memo_label", {
                    used: utf8ByteLength(this.requestMemo),
                    max: MAX_PAYMENT_MEMO_BYTES,
                  })}
                </label>
                <input
                  placeholder=${t("chat.modal_memo_placeholder")}
                  .value=${this.requestMemo}
                  @keydown=${(e: KeyboardEvent) =>
                    e.key === "Enter" && this.submitInlineRequest()}
                  @input=${(e: Event) =>
                    (this.requestMemo = truncateUtf8Bytes(
                      (e.target as HTMLInputElement).value,
                    ))}
                />
                ${this.requestError
                  ? html`<p class="err">${this.requestError}</p>`
                  : null}
                <div class="req-modal-actions">
                  <button @click=${() => (this.showRequestModal = false)}>
                    ${t("common.cancel")}
                  </button>
                  <button class="primary" @click=${this.submitInlineRequest}>
                    ${t("chat.modal_post_request")}
                  </button>
                </div>
              </div>
            </div>
          `
        : null}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-screen": ChatScreen;
  }
}
