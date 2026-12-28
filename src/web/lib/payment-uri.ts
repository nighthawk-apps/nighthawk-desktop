import { formatDrkAtomic, parseDrkAtomic } from "./amount.ts";

/** DarkFi payment URI: `drk:<address>?amount=&memo=` (memo is UTF-8, then base64). */

export interface PaymentUri {
  address: string;
  /** Human-readable DRK amount string, if present. */
  amount?: string;
  memo?: string;
}

const MAX_ADDRESS_LENGTH = 256;
const SCHEME = /^(drk|darkfi):/i;
/** UnifOMR metadata encodes user-memo length as `u8` (FFI `MAX_PAYMENT_MEMO_BYTES`). */
export const MAX_PAYMENT_MEMO_BYTES = 255;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function utf8ByteLength(s: string): number {
  return textEncoder.encode(s).length;
}

export function truncateUtf8Bytes(
  s: string,
  maxBytes = MAX_PAYMENT_MEMO_BYTES,
): string {
  const bytes = textEncoder.encode(s);
  if (bytes.length <= maxBytes) return s;
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return new TextDecoder("utf-8").decode(bytes.subarray(0, end));
}

function decodeBase64Memo(memoParam: string): string | undefined {
  // Base64 expands 255 bytes to at most 340 chars (+ small padding margin).
  if (memoParam.length > Math.ceil(MAX_PAYMENT_MEMO_BYTES / 3) * 4 + 4) {
    return undefined;
  }
  try {
    // Other wallets may leave "+" unescaped, which a query string reads as a space, or
    // use the URL-safe alphabet.
    const bin = atob(memoParam.replace(/[ -]/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) & 0xff;
    if (bytes.length > MAX_PAYMENT_MEMO_BYTES) return undefined;
    const text = textDecoder.decode(bytes);
    if ([...text].some((ch) => (ch.codePointAt(0) ?? 0) < 32)) {
      return undefined;
    }
    return text;
  } catch {
    return undefined;
  }
}

/** True for a payment link, which a bare address is not. */
export function isPaymentUri(text: string): boolean {
  return SCHEME.test(text.trim());
}

/**
 * Parse a `drk:` or `darkfi:` payment URI or a bare address.
 * Returns null if the string is empty / not a usable address.
 */
export function parsePaymentUri(raw: string): PaymentUri | null {
  const input = raw.trim();
  if (!input) return null;

  if (!isPaymentUri(input)) {
    if (
      input.length > MAX_ADDRESS_LENGTH ||
      /\s/.test(input) ||
      [...input].some((ch) => ch.charCodeAt(0) < 32)
    ) {
      return null;
    }
    // Bare address paste
    if (input.length >= 16) return { address: input };
    return null;
  }

  try {
    const withoutScheme = input.replace(SCHEME, "");
    const q = withoutScheme.indexOf("?");
    const addressRaw = (q >= 0 ? withoutScheme.slice(0, q) : withoutScheme)
      .replace(/^\/\//, "")
      .trim();
    if (
      !addressRaw ||
      addressRaw.length > MAX_ADDRESS_LENGTH ||
      /\s/.test(addressRaw) ||
      [...addressRaw].some((ch) => ch.charCodeAt(0) < 32)
    ) {
      return null;
    }

    const query = q >= 0 ? withoutScheme.slice(q + 1) : "";
    // Two amounts in one link: one wallet would pay the first and another the second.
    const params = new Map<string, string>();
    for (const [name, value] of new URLSearchParams(query)) {
      const key = name.toLowerCase();
      if (params.has(key)) return null;
      params.set(key, value);
    }

    // This wallet would pay the request in DRK.
    const token = params.get("token");
    if (token && token.toUpperCase() !== "DRK") return null;

    let amount: string | undefined;
    const amountParam = params.get("amount");
    if (amountParam != null && amountParam !== "") {
      // Older phone versions write "7." and ".5".
      const atomic = parseDrkAtomic(amountParam.replace(/^\./, "0.").replace(/\.$/, ""));
      if (atomic === null) return null;
      amount = formatDrkAtomic(atomic);
    }

    let memo: string | undefined;
    const memoParam = params.get("memo");
    if (memoParam) {
      memo = decodeBase64Memo(memoParam);
    }

    return { address: addressRaw, amount, memo };
  } catch {
    return null;
  }
}

/** The shape of a DarkFi address. The wallet core checks the checksum. */
export function addressLooksValid(address: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{40,64}$/.test(address.trim());
}

/** Build a `drk:` invoice. Memo is UTF-8 then standard base64, matching {@link parsePaymentUri}. */
export function buildPaymentUri(
  address: string,
  amount?: string,
  memo?: string,
): string {
  const params = new URLSearchParams();
  const trimmedAmount = amount?.trim();
  if (trimmedAmount) params.set("amount", trimmedAmount);
  const trimmedMemo = memo?.trim();
  if (trimmedMemo) {
    const bytes = textEncoder.encode(truncateUtf8Bytes(trimmedMemo));
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    params.set("memo", btoa(bin));
  }
  const query = params.toString();
  return query ? `drk:${address}?${query}` : `drk:${address}`;
}

/** Apply pasted text: if `drk:` URI, fill fields; else treat as address. */
export function applyRecipientPaste(
  text: string,
): { address: string; amount?: string; memo?: string } | null {
  const parsed = parsePaymentUri(text);
  if (!parsed) return null;
  return parsed;
}
