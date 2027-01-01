import { LitElement, html, css } from "lit";
import { customElement, state, property } from "lit/decorators.js";
import jsQR from "jsqr";
import { askConfirm, showNotice } from "../lib/confirm";
import {
  api,
  formatInvokeError,
  spendReady,
  type AddressBookEntry,
  type LightSyncState,
  type TokenBalance,
} from "../lib/api";
import { mayStillLand } from "../lib/failed-sends";
import { formatDrkAtomic, NATIVE_DRK_TOKEN_ID, parseAtomicDecimal } from "../lib/amount";
import { playNighthawkSound } from "../lib/sounds";
import {
  addressLooksValid,
  applyRecipientPaste,
  MAX_PAYMENT_MEMO_BYTES,
  truncateUtf8Bytes,
  utf8ByteLength,
  isPaymentUri,
} from "../lib/payment-uri";
import {
  canEmitChatReceipt,
  CHAT_RECEIPT_EVENT,
  consumeChatPayContext,
  encodeReceiptForChat,
  shouldSendPaymentNotice,
  type ChatPayContext,
  type ChatReceipt,
  type ChatReceiptDetail,
} from "../lib/chat-wallet";
import {
  validateFeeEstimate,
  validateSendSubmission,
  type SendValidationErrorCode,
} from "../lib/transfer-validation";
import { formatLightSyncMethod, isLightSyncLive } from "../lib/sync-label";
import {
  qrImageDimensionsTooLarge,
  qrImageFileTooLarge,
  qrScanCanvasSize,
  qrScanTiles,
  rejectQrImageBeforeDecode,
  type QrImageRejectReason,
} from "../lib/qr-image-bounds";
import { t } from "../i18n";
import { paymentArt, paymentArtStyles, type PaymentPhase } from "./payment-art";

function qrImageRejectText(reason: QrImageRejectReason): string {
  switch (reason) {
    case "too_large":
      return t("send.qr_image_too_large");
    case "too_many_pixels":
      return t("send.qr_image_too_many_pixels");
    case "unreadable":
      return t("send.qr_image_unreadable");
  }
}

function sendErrorText(code: SendValidationErrorCode): string {
  switch (code) {
    case "not_spend_ready":
      return t("send.wait_error");
    case "missing_recipient":
      return t("wallet.recipient_required");
    case "invalid_recipient":
      return t("dao.recipient_invalid");
    case "invalid_amount":
      return t("send.invalid_amount");
    case "insufficient_drk_amount_and_fee":
      return t("send.err_not_enough_drk");
    case "unknown_token":
      return t("send.err_unknown_token");
    case "insufficient_token":
      return t("send.err_not_enough_token");
    case "insufficient_drk_fee":
      return t("send.err_not_enough_drk_fee");
  }
}

@customElement("send-flow")
export class SendFlow extends LitElement {
  /** The user hid the balance. */
  @property({ type: Boolean }) discreet = false;
  @state() private recipient = "";
  @state() private amount = "";
  @state() private memo = "";
  @state() private tokenId = "";
  @state() private tokens: TokenBalance[] = [];
  @state() private book: AddressBookEntry[] = [];
  @state() private selectedContactId = "";
  @state() private fee: number | null = null;
  @state() private result = "";
  @state() private phase: PaymentPhase | null = null;
  @state() private error = "";
  @state() private busy = false;
  @state() private saveLabel = "";
  @state() private scanHint = "";
  @state() private sync: LightSyncState | null = null;
  @state() private localeTick = 0;
  private chatPayContext: ChatPayContext | null = null;
  private onShellSync = (e: Event) => {
    const snap = (e as CustomEvent<LightSyncState>).detail;
    if (snap) this.sync = snap;
  };
  private onLocale = () => {
    this.localeTick++;
  };

  static styles = [
    paymentArtStyles,
    css`
    label {
      display: block;
      margin-top: 12px;
      font-size: var(--font-size-sm);
      color: var(--color-text-muted);
    }
    input,
    textarea,
    select {
      width: 100%;
      box-sizing: border-box;
      margin-top: 6px;
      padding: 12px;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
      background: var(--color-elevated);
      color: var(--color-text-header);
      font-family: inherit;
    }
    input:focus,
    textarea:focus,
    select:focus {
      border-image: var(--frame-accent);
    }
    .row {
      display: flex;
      gap: 8px;
      margin-top: 16px;
    }
    .row.tight {
      margin-top: 8px;
      align-items: stretch;
    }
    .row.tight select {
      margin-top: 0;
      flex: 1;
    }
    .row.tight button.compact {
      flex: 0 0 auto;
      padding: 10px 12px;
    }
    button {
      flex: 1;
      padding: 12px;
      border: var(--frame-border);
      border-image: var(--frame-accent);
      border-radius: var(--border-radius-md);
      background: var(--fill-accent);
      color: var(--color-on-accent);
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
    button.secondary {
      background: var(--color-secondary-fill);
      color: var(--color-text-header);
      border-image: var(--frame);
    }
    button.danger {
      background: var(--color-dangerous-banner-bg);
      color: var(--color-dangerous-banner-fg);
      border-image: var(--frame-danger);
    }
    .msg {
      margin-top: 12px;
      font-size: var(--font-size-sm);
    }
    .err {
      color: var(--color-dangerous);
    }
    .ok {
      color: var(--color-accent-muted);
      word-break: break-all;
    }
    .hint {
      color: var(--color-text-muted);
      font-size: var(--font-size-xs);
      margin-top: 6px;
    }
    .tiers {
      display: flex;
      gap: 6px;
      margin-top: 8px;
    }
    .tiers button {
      font-size: var(--font-size-xs);
      padding: 8px;
    }
    .tiers button.active {
      outline: 2px solid var(--color-accent);
    }
    input[type="file"] {
      display: none;
    }
  `,
  ];

  override async connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
    const staged = consumeChatPayContext();
    if (staged) {
      const parsed = applyRecipientPaste(staged.raw);
      if (parsed) this.applyParsed(parsed);
      this.chatPayContext = staged.context ?? {
        raw: staged.raw,
        channel: "",
        dmMode: false,
        receiptId: `r-${Date.now()}`,
      };
    }
    void this.pollSync();
    window.addEventListener("nighthawk-sync-updated", this.onShellSync);
    try {
      this.tokens = await api.listTokenBalances();
    } catch {
      /* wallet may still be settling */
    }
    try {
      this.book = await api.addressBookList();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private applyParsed(parsed: {
    address: string;
    amount?: string;
    memo?: string;
  }) {
    this.recipient = parsed.address;
    if (parsed.amount) this.amount = parsed.amount;
    if (parsed.memo) this.memo = truncateUtf8Bytes(parsed.memo);
    this.scanHint =
      parsed.amount || parsed.memo
        ? t("send.filled_from_uri")
        : t("send.address_filled");
  }

  private onRecipientInput(e: Event) {
    const v = (e.target as HTMLInputElement).value;
    // Another recipient, or another amount for the same one, does not pay the chat request.
    this.chatPayContext = null;
    // Live-detect drk: URIs as the user pastes
    if (isPaymentUri(v)) {
      const parsed = applyRecipientPaste(v);
      if (parsed) {
        this.applyParsed(parsed);
        return;
      }
    }
    this.recipient = v;
  }

  private onRecipientPaste(e: ClipboardEvent) {
    const text = e.clipboardData?.getData("text") ?? "";
    this.chatPayContext = null;
    if (!isPaymentUri(text)) return;
    const parsed = applyRecipientPaste(text);
    if (!parsed) return;
    e.preventDefault();
    this.applyParsed(parsed);
  }

  private async onQrFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this.error = "";
    this.scanHint = t("send.scanning_qr");
    try {
      if (qrImageFileTooLarge(file.size)) {
        this.scanHint = "";
        this.error = t("send.qr_image_too_large");
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const rejected = rejectQrImageBeforeDecode(file.size, bytes);
      if (rejected) {
        this.scanHint = "";
        this.error = qrImageRejectText(rejected);
        return;
      }
      const bitmap = await createImageBitmap(file);
      try {
        if (qrImageDimensionsTooLarge(bitmap.width, bitmap.height)) {
          this.scanHint = "";
          this.error = t("send.qr_image_too_many_pixels");
          return;
        }
        const scanSize = qrScanCanvasSize(bitmap.width, bitmap.height);
        const canvas = document.createElement("canvas");
        canvas.width = scanSize.width;
        canvas.height = scanSize.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error(t("send.canvas_unavailable"));
        ctx.drawImage(bitmap, 0, 0, scanSize.width, scanSize.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let code = jsQR(img.data, img.width, img.height);
        // Downscaling can shrink a small QR in a large photo below what jsQR
        // reads. Scan overlapping full-resolution tiles, each no larger than
        // the bounded canvas, when the downscaled scan finds nothing.
        if (
          !code?.data &&
          (scanSize.width !== bitmap.width || scanSize.height !== bitmap.height)
        ) {
          for (const tile of qrScanTiles(bitmap.width, bitmap.height)) {
            canvas.width = tile.width;
            canvas.height = tile.height;
            ctx.drawImage(
              bitmap,
              tile.x,
              tile.y,
              tile.width,
              tile.height,
              0,
              0,
              tile.width,
              tile.height,
            );
            const part = ctx.getImageData(0, 0, tile.width, tile.height);
            code = jsQR(part.data, part.width, part.height);
            if (code?.data) break;
          }
        }
        this.applyQrPayload(code?.data);
      } finally {
        bitmap.close();
      }
    } catch (err: unknown) {
      this.scanHint = "";
      this.error = formatInvokeError(err);
    }
  }

  /** Fill the recipient from a decoded QR payload, or set a scan error. */
  private applyQrPayload(data: string | undefined) {
    if (!data) {
      this.scanHint = "";
      this.error = t("send.qr_not_found");
      return;
    }
    const parsed = applyRecipientPaste(data);
    if (!parsed) {
      // Raw QR payload that isn't a drk: URI — use as address if plausible
      const trimmed = data.trim();
      if (addressLooksValid(trimmed)) {
        this.chatPayContext = null;
        this.recipient = trimmed;
        this.scanHint = t("send.address_filled_qr");
        return;
      }
      this.error = t("send.qr_no_address");
      this.scanHint = "";
      return;
    }
    this.chatPayContext = null;
    this.applyParsed(parsed);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("nh-locale-changed", this.onLocale);
    window.removeEventListener("nighthawk-sync-updated", this.onShellSync);
  }

  private async pollSync() {
    try {
      this.sync = await api.walletLightSync();
    } catch {
      /* send stays disabled until a snapshot arrives */
    }
  }

  private balanceOf(tokenId: string): string {
    if (this.discreet) return "";
    const atomic = parseAtomicDecimal(
      this.tokens.find((tok) => tok.tokenId === tokenId)?.balanceAtomic ?? "",
    );
    return atomic === null ? "" : ` (${formatDrkAtomic(atomic)})`;
  }

  private async estimate() {
    this.error = "";
    const validated = validateFeeEstimate({
      sync: this.sync,
      recipient: this.recipient,
      amount: this.amount,
      memo: this.memo,
      tokenId: this.tokenId,
    });
    if (!validated.ok) {
      this.error = sendErrorText(validated.code);
      return;
    }
    try {
      this.fee = await api.estimateFee({
        recipient: validated.recipient,
        amount: validated.amount,
        memo: validated.memo,
        tokenId: validated.tokenId,
      });
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private emitChatReceipt(
    phase: "broadcasted" | "failed",
    address: string,
    txId?: string,
  ) {
    if (!this.chatPayContext) return;
    // The card counts in DRK. Another token was not what the request asked for.
    if (this.tokenId && this.tokenId !== NATIVE_DRK_TOKEN_ID) return;
    const expectedAddr = applyRecipientPaste(this.chatPayContext.raw)?.address?.trim();
    if (expectedAddr && expectedAddr !== address.trim()) {
      return;
    }
    if (!canEmitChatReceipt(this.chatPayContext)) {
      return;
    }
    const receipt: ChatReceipt = {
      id: this.chatPayContext.receiptId,
      phase,
      amount: this.amount.trim() || "0",
      address,
      memo: this.memo.trim() || undefined,
      txId,
    };
    const encoded = encodeReceiptForChat(receipt);
    const detail: ChatReceiptDetail = {
      context: this.chatPayContext,
      receipt,
      encoded,
    };
    window.dispatchEvent(new CustomEvent(CHAT_RECEIPT_EVENT, { detail }));
    this.dispatchEvent(
      new CustomEvent("chat-receipt", {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async send() {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    this.result = "";
    this.phase = null;
    try {
      let drkAtomic: string;
      try {
        this.tokens = await api.listTokenBalances();
        drkAtomic = await api.walletBalance();
      } catch (e: unknown) {
        this.error = formatInvokeError(e);
        return;
      }

      const validated = validateSendSubmission({
        sync: this.sync,
        recipient: this.recipient,
        amount: this.amount,
        memo: this.memo,
        tokenId: this.tokenId,
        tokens: this.tokens,
        drkBalanceAtomic: drkAtomic,
        estimatedFeeAtomic: this.fee,
      });
      if (!validated.ok) {
        this.error = sendErrorText(validated.code);
        return;
      }

      const dest = validated.recipient;
      const amount = `${validated.amount} ${this.tokenName(validated.tokenId)}`;
      if (!(await askConfirm({ message: t("send.confirm_prompt", { amount, dest }), action: t("common.send") }))) {
        return;
      }
      try {
        const parsed = applyRecipientPaste(this.recipient);
        if (parsed && isPaymentUri(this.recipient)) {
          this.applyParsed(parsed);
        }
        this.phase = "sending";
        this.result = await api.sendDrk({
          recipient: validated.recipient,
          amount: validated.amount,
          memo: validated.memo,
          tokenId: validated.tokenId,
        });
        this.phase = "sent";
        playNighthawkSound("sent");
        const ctx = this.chatPayContext;
        const expectedAddr = ctx
          ? applyRecipientPaste(ctx.raw)?.address?.trim()
          : undefined;
        const isNativeDrk = !this.tokenId || this.tokenId === NATIVE_DRK_TOKEN_ID;
        const matchesRequest =
          Boolean(ctx) &&
          isNativeDrk &&
          (!expectedAddr || expectedAddr === dest.trim());
        if (matchesRequest && shouldSendPaymentNotice(ctx)) {
          const contact = ctx!.channel.trim();
          const txHash = this.result;
          this.clearPayment();
          try {
            await api.sendPaymentNotice(contact, txHash);
          } catch (noticeErr: unknown) {
            this.scanHint = t("chat.receipt_saved_locally", {
              error: formatInvokeError(noticeErr),
            });
          }
        } else {
          this.emitChatReceipt("broadcasted", dest, this.result);
          this.clearPayment();
        }
      } catch (e: unknown) {
        this.phase = "failed";
        this.error = formatInvokeError(e);
        if (mayStillLand(this.error)) {
          this.clearPayment();
        } else if (!shouldSendPaymentNotice(this.chatPayContext)) {
          this.emitChatReceipt("failed", dest);
        }
        await showNotice(t("chat.payment_failed"), this.error);
      }
    } finally {
      this.busy = false;
    }
  }

  /** Another click must not repeat a payment that was made, or may have been. */
  private clearPayment() {
    this.chatPayContext = null;
    this.recipient = "";
    this.amount = "";
    this.memo = "";
    this.selectedContactId = "";
    this.scanHint = "";
  }

  private tokenName(tokenId?: string): string {
    if (!tokenId) return "DRK";
    const known = this.tokens.find((tok) => tok.tokenId === tokenId);
    return known?.displayLabel || `${tokenId.slice(0, 12)}…`;
  }

  private async saveContact() {
    if (!this.recipient.trim() || !this.saveLabel.trim()) return;
    if (!addressLooksValid(this.recipient)) {
      this.error = sendErrorText("invalid_recipient");
      return;
    }
    this.error = "";
    try {
      this.book = await api.addressBookUpsert({
        id: `c${Date.now()}`,
        label: this.saveLabel.trim(),
        address: this.recipient.trim(),
        notes: "",
      });
      this.saveLabel = "";
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private async removeSelectedContact() {
    if (!this.selectedContactId) return;
    try {
      this.book = await api.addressBookRemove(this.selectedContactId);
      this.selectedContactId = "";
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  render() {
    void this.localeTick;
    return html`
      <label>${t("send.token_label")}</label>
      <select
        @change=${(e: Event) => {
          const val = (e.target as HTMLSelectElement).value;
          this.tokenId = val;
          if (val && val.toUpperCase() !== "DRK" && val !== NATIVE_DRK_TOKEN_ID) {
            this.chatPayContext = null;
          }
        }}
      >
        <option value="" .selected=${!this.tokenId}>${t("token.drk_native")}${this.balanceOf(NATIVE_DRK_TOKEN_ID)}</option>
        ${this.tokens
          .filter((tok) => tok.tokenId !== NATIVE_DRK_TOKEN_ID)
          .map(
            (tok) => html`
              <option value=${tok.tokenId} .selected=${tok.tokenId === this.tokenId}>${this.tokenName(tok.tokenId)}${this.balanceOf(tok.tokenId)}</option>
            `,
          )}
      </select>
      <label>${t("wallet.amount")}</label>
      <input
        .value=${this.amount}
        placeholder="0.0"
        @input=${(e: Event) =>
          (this.amount = (e.target as HTMLInputElement).value)}
      />
      <label>${t("wallet.address_book")}</label>
      <div class="row tight">
        <select
          @change=${(e: Event) => {
            const id = (e.target as HTMLSelectElement).value;
            this.selectedContactId = id;
            const entry = this.book.find((c) => c.id === id);
            if (entry) {
              this.chatPayContext = null;
              this.recipient = entry.address;
            }
          }}
        >
          <option value="" .selected=${!this.selectedContactId}>${t("send.select_contact")}</option>
          ${this.book.map(
            (c) =>
              html`<option value=${c.id} .selected=${c.id === this.selectedContactId}>${c.label}</option>`,
          )}
        </select>
        ${this.selectedContactId
          ? html`
              <button
                class="danger compact"
                title=${t("send.remove_contact")}
                @click=${this.removeSelectedContact}
              >
                ${t("common.remove")}
              </button>
            `
          : null}
      </div>
      <label>${t("send.recipient_label")}</label>
      <input
        .value=${this.recipient}
        placeholder=${t("send.recipient_placeholder")}
        @input=${this.onRecipientInput}
        @paste=${this.onRecipientPaste}
      />
      <div class="row tight">
        <input
          placeholder=${t("send.save_label_placeholder")}
          .value=${this.saveLabel}
          @input=${(e: Event) =>
            (this.saveLabel = (e.target as HTMLInputElement).value)}
        />
        <button class="secondary" @click=${this.saveContact}>
          ${t("common.save")}
        </button>
        <button
          class="secondary"
          @click=${() =>
            this.shadowRoot?.querySelector<HTMLInputElement>("#qr-file")?.click()}
        >
          ${t("send.scan_qr_image")}
        </button>
        <input
          id="qr-file"
          type="file"
          accept="image/*"
          @change=${this.onQrFile}
        />
      </div>
      ${this.scanHint ? html`<p class="hint">${this.scanHint}</p>` : null}
      <label>
        ${t("send.memo_label", {
          used: utf8ByteLength(this.memo),
          max: MAX_PAYMENT_MEMO_BYTES,
        })}
      </label>
      <textarea
        rows="2"
        .value=${this.memo}
        @input=${(e: Event) =>
          (this.memo = truncateUtf8Bytes(
            (e.target as HTMLTextAreaElement).value,
          ))}
      ></textarea>
      ${this.fee !== null
        ? html`<p class="msg">
            ${t("send.scheduled_fee", { fee: formatDrkAtomic(this.fee) })}
          </p>`
        : null}
      ${spendReady(this.sync)
        ? null
        : html`<p class="msg">
            ${!this.sync || isLightSyncLive(this.sync)
              ? t("send.wait_error")
              : formatLightSyncMethod(this.sync)}
          </p>`}
      <div class="row">
        <button
          class="secondary"
          ?disabled=${this.busy || !spendReady(this.sync)}
          @click=${this.estimate}
        >
          ${t("wallet.estimate_fee")}
        </button>
        <button
          ?disabled=${this.busy || !spendReady(this.sync)}
          @click=${this.send}
        >
          ${this.busy ? t("send.sending") : t("common.send")}
        </button>
      </div>
      ${this.phase ? paymentArt(this.phase) : null}
      ${this.result
        ? html`<p class="msg ok">
            ${t("send.broadcasted", { tx: this.result })}
          </p>`
        : null}
      ${this.error ? html`<p class="msg err">${this.error}</p>` : null}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "send-flow": SendFlow;
  }
}
