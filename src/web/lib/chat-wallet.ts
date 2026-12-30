import { formatDrkAtomic, isNativeTokenId, parseAtomicDecimal } from "./amount.ts";
import { isPaymentUri, parsePaymentUri, utf8ByteLength, type PaymentUri } from "./payment-uri.ts";

export interface ChatInvoice extends PaymentUri {
  raw: string;
}

export type ReceiptPhase = "pending" | "broadcasted" | "confirmed" | "failed";

export interface ChatReceipt {
  id: string;
  phase: ReceiptPhase;
  amount: string;
  address: string;
  memo?: string;
  txId?: string;
}

export interface ChatPayContext {
  raw: string;
  channel: string;
  dmMode: boolean;
  peerPublic?: string;
  receiptId: string;
  supportsWalletFrames?: boolean;
}

export interface ChatReceiptDetail {
  context: ChatPayContext | null;
  receipt: ChatReceipt;
  encoded: string;
}

const RECEIPT_PREFIX = "nh-receipt:v1";
const PAYMENT_NOTICE_PREFIX = "NHPAY1:";
const CLUE_KEY_PREFIX = "NHCLUE1:";
const MAX_CHAT_RECEIPT_BYTES = 512;

export function isPaymentNoticeFrame(text: string): boolean {
  return text.trimStart().startsWith(PAYMENT_NOTICE_PREFIX);
}

export function isClueKeyFrame(text: string): boolean {
  return text.trimStart().startsWith(CLUE_KEY_PREFIX);
}

export function isReservedWalletFrame(text: string): boolean {
  return isPaymentNoticeFrame(text) || isClueKeyFrame(text);
}

export function shouldSendPaymentNotice(ctx: ChatPayContext | null | undefined): boolean {
  return canEmitChatReceipt(ctx) && Boolean(ctx?.supportsWalletFrames);
}

export function formatNoticeAmount(
  valueAtomic: string,
  tokenId: string,
  tokenLabel: string | null,
): string {
  const atomic = parseAtomicDecimal(valueAtomic) ?? 0n;
  const formatted = formatDrkAtomic(atomic);
  if (isNativeTokenId(tokenId)) {
    return `${formatted} DRK`;
  }
  const label = tokenLabel?.trim() || `${tokenId.slice(0, 8)}…`;
  return `${formatted} ${label}`;
}

export function findInvoice(text: string): ChatInvoice | null {
  for (const token of text.split(/\s+/)) {
    const raw = token.replace(/[.,;)]+$/, "");
    if (!isPaymentUri(raw)) continue;
    const parsed = parsePaymentUri(raw);
    if (!parsed?.address) continue;
    return { raw, ...parsed };
  }
  return null;
}

export function encodeReceipt(receipt: ChatReceipt): string {
  const memo = receipt.memo?.trim()
    ? btoa(unescape(encodeURIComponent(receipt.memo)))
    : "-";
  const tx = receipt.txId?.trim() || "-";
  return [
    RECEIPT_PREFIX,
    receipt.phase,
    receipt.id.replaceAll("|", ""),
    receipt.amount.replaceAll("|", ""),
    receipt.address.replaceAll("|", ""),
    memo,
    tx,
  ].join("|");
}

export function parseReceipt(text: string): ChatReceipt | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(`${RECEIPT_PREFIX}|`)) return null;
  const parts = trimmed.split("|");
  if (parts.length < 7) return null;
  const phase = parts[1] as ReceiptPhase;
  if (!["pending", "broadcasted", "confirmed", "failed"].includes(phase)) return null;
  let memo: string | undefined;
  if (parts[5] !== "-") {
    try {
      memo = decodeURIComponent(escape(atob(parts[5])));
    } catch {
      memo = undefined;
    }
  }
  const tx = parts[6] && parts[6] !== "-" ? parts[6] : undefined;
  return {
    id: parts[2],
    phase,
    amount: parts[3],
    address: parts[4],
    memo,
    txId: tx,
  };
}

/** The card says all of it, so the raw link or receipt line need not be shown as well. */
export function isOnlyPayment(text: string): boolean {
  return (
    isPaymentNoticeFrame(text) ||
    parseReceipt(text) !== null ||
    (!/\s/.test(text.trim()) && findInvoice(text) !== null)
  );
}

export function isClearnetHttp(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return lower.startsWith("http://") || lower.startsWith("https://");
}

export function canEmitChatReceipt(ctx: ChatPayContext | null | undefined): boolean {
  if (!ctx || !ctx.dmMode) return false;
  const ch = ctx.channel.trim();
  return ch !== "" && !ch.startsWith("#");
}

export const CHAT_PAY_URI_KEY = "nighthawk.chatPayUri";
export const CHAT_PAY_CONTEXT_KEY = "nighthawk.chatPayContext";
export const CHAT_RECEIPT_EVENT = "nighthawk-chat-receipt";

export function encodeReceiptForChat(
  receipt: ChatReceipt,
  maxBytes = MAX_CHAT_RECEIPT_BYTES,
): string {
  const full = encodeReceipt(receipt);
  if (utf8ByteLength(full) <= maxBytes) return full;
  return encodeReceipt({ ...receipt, memo: undefined });
}

export function stageChatPayContext(
  context: ChatPayContext,
  storage: Pick<Storage, "setItem"> = sessionStorage,
): void {
  storage.setItem(CHAT_PAY_URI_KEY, context.raw);
  storage.setItem(CHAT_PAY_CONTEXT_KEY, JSON.stringify(context));
}

export function consumeChatPayContext(
  storage: Pick<Storage, "getItem" | "removeItem"> = sessionStorage,
): { raw: string; context: ChatPayContext | null } | null {
  const rawUri = storage.getItem(CHAT_PAY_URI_KEY);
  const rawContext = storage.getItem(CHAT_PAY_CONTEXT_KEY);
  storage.removeItem(CHAT_PAY_URI_KEY);
  storage.removeItem(CHAT_PAY_CONTEXT_KEY);

  let context: ChatPayContext | null = null;
  if (rawContext) {
    try {
      const parsed = JSON.parse(rawContext) as ChatPayContext;
      if (parsed && typeof parsed.raw === "string" && typeof parsed.channel === "string") {
        context = parsed;
      }
    } catch {
      context = null;
    }
  }
  const raw = rawUri ?? context?.raw ?? "";
  if (!raw) return null;
  return { raw, context };
}
