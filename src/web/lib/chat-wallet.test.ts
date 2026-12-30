import { NATIVE_DRK_TOKEN_ID } from "./amount.ts";
import {
  canEmitChatReceipt,
  CHAT_PAY_CONTEXT_KEY,
  CHAT_PAY_URI_KEY,
  consumeChatPayContext,
  encodeReceipt,
  encodeReceiptForChat,
  findInvoice,
  formatNoticeAmount,
  isClearnetHttp,
  isClueKeyFrame,
  isOnlyPayment,
  isPaymentNoticeFrame,
  isReservedWalletFrame,
  parseReceipt,
  shouldSendPaymentNotice,
  stageChatPayContext,
} from "./chat-wallet.ts";

const invoice = findInvoice("pay me drk:fRGoBKrJuxKutPqQVGu6Mpp94uEREg6yDG9MZponXoJ1KzMGEeSAtjxm?amount=1");
if (!invoice || !invoice.address.startsWith("fRGo") || invoice.amount !== "1") {
  throw new Error(`invoice parse failed ${JSON.stringify(invoice)}`);
}

const encoded = encodeReceipt({
  id: "r1",
  phase: "pending",
  amount: "2",
  address: "addr",
  memo: "lunch",
});
const parsed = parseReceipt(encoded);
if (!parsed || parsed.phase !== "pending" || parsed.memo !== "lunch" || parsed.amount !== "2") {
  throw new Error(`receipt round trip failed ${JSON.stringify(parsed)}`);
}

if (!isClearnetHttp("https://dark.fi/docs") || isClearnetHttp("fud://abc")) {
  throw new Error("clearnet guard mismatch");
}

const mem = new Map<string, string>();
const store = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
stageChatPayContext(
  {
    raw: "drk:addr1?amount=1",
    channel: "#nighthawk",
    dmMode: false,
    receiptId: "r-99",
  },
  store,
);
if (!mem.get(CHAT_PAY_URI_KEY) || !mem.get(CHAT_PAY_CONTEXT_KEY)) {
  throw new Error("expected staged chat pay URI and context");
}
const consumed = consumeChatPayContext(store);
if (
  !consumed ||
  consumed.raw !== "drk:addr1?amount=1" ||
  consumed.context?.channel !== "#nighthawk" ||
  consumed.context?.receiptId !== "r-99" ||
  mem.size !== 0
) {
  throw new Error(`unexpected consumed context: ${JSON.stringify(consumed)}`);
}

const compact = encodeReceiptForChat({
  id: "r-big",
  phase: "broadcasted",
  amount: "5",
  address: "fRGoBKrJuxKutPqQVGu6Mpp94uEREg6yDG9MZponXoJ1KzMGEeSAtjxm",
  memo: "x".repeat(400),
  txId: "a".repeat(64),
});
const compactParsed = parseReceipt(compact);
if (!compactParsed || compactParsed.memo !== undefined || compactParsed.txId !== "a".repeat(64)) {
  throw new Error(`expected long memo stripped to fit 512B limit: ${compact}`);
}

const link = "drk:fRGoBKrJuxKutPqQVGu6Mpp94uEREg6yDG9MZponXoJ1KzMGEeSAtjxm?amount=2";
for (const [text, only] of [
  [compact, true],
  [` ${link} `, true],
  [`for the coffee ${link}`, false],
  ["no payment here", false],
] as const) {
  if (isOnlyPayment(text) !== only) throw new Error(`isOnlyPayment(${text}) should be ${only}`);
}

if (canEmitChatReceipt({ raw: "drk:x", channel: "#general", dmMode: true, receiptId: "1" })) {
  throw new Error("receipt must never emit to a public #channel even if dmMode is true");
}
if (canEmitChatReceipt({ raw: "drk:x", channel: "  ", dmMode: true, receiptId: "2" })) {
  throw new Error("receipt must never emit with blank channel");
}
if (canEmitChatReceipt({ raw: "drk:x", channel: "Alice", dmMode: false, receiptId: "3" })) {
  throw new Error("receipt must never emit when dmMode is false");
}
if (!canEmitChatReceipt({ raw: "drk:x", channel: "Alice", dmMode: true, receiptId: "4" })) {
  throw new Error("receipt should emit in valid DM context");
}

if (!isPaymentNoticeFrame("  NHPAY1:abc") || isPaymentNoticeFrame("hi NHPAY1:abc")) {
  throw new Error("isPaymentNoticeFrame mismatch");
}
if (!isClueKeyFrame("NHCLUE1:abc") || isClueKeyFrame("hi NHCLUE1:abc")) {
  throw new Error("isClueKeyFrame mismatch");
}
if (!isReservedWalletFrame("NHPAY1:x") || !isReservedWalletFrame("  NHCLUE1:x") || isReservedWalletFrame("text")) {
  throw new Error("isReservedWalletFrame mismatch");
}
if (!isOnlyPayment("NHPAY1:abc")) {
  throw new Error("NHPAY1: frame must be treated as payment-only so raw text is hidden");
}
if (shouldSendPaymentNotice({ raw: "drk:x", channel: "Alice", dmMode: true, receiptId: "5" })) {
  throw new Error("shouldSendPaymentNotice must be false without supportsWalletFrames");
}
if (
  shouldSendPaymentNotice({
    raw: "drk:x",
    channel: "#nighthawk",
    dmMode: true,
    receiptId: "6",
    supportsWalletFrames: true,
  })
) {
  throw new Error("shouldSendPaymentNotice must be false in public channels");
}
if (
  !shouldSendPaymentNotice({
    raw: "drk:x",
    channel: "Alice",
    dmMode: true,
    receiptId: "7",
    supportsWalletFrames: true,
  })
) {
  throw new Error("shouldSendPaymentNotice must be true for omr4 DM contact");
}
if (formatNoticeAmount("150000000", NATIVE_DRK_TOKEN_ID, null) !== "1.5 DRK") {
  throw new Error("native DRK notice amount formatting mismatch");
}
if (formatNoticeAmount("250000000", "tok_custom_123456", "GOLD") !== "2.5 GOLD") {
  throw new Error("labeled token notice amount formatting mismatch");
}
if (formatNoticeAmount("9007199254740993", "tok_custom_123456", null) !== "90071992.54740993 tok_cust…") {
  throw new Error("large unlabeled token notice amount formatting mismatch");
}
