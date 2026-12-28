/** Parse a human DRK decimal string to atomic units without IEEE-754. */

export const DRK_DECIMALS = 8;
const MAX_DRK_HUMAN = 21_000_000n;

const MAX_DRK_ATOMIC = MAX_DRK_HUMAN * 10n ** BigInt(DRK_DECIMALS);
/** The largest balance the wallet core reports, and the most one mint makes. Only DRK has a smaller supply. */
export const MAX_TOKEN_ATOMIC = (1n << 63n) - 1n;

export function parseDrkAtomic(amount: string, max = MAX_DRK_ATOMIC): bigint | null {
  const trimmed = amount.trim();
  if (!trimmed || !/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [wholeRaw, fracRaw = ""] = trimmed.split(".");
  if (fracRaw.length > DRK_DECIMALS) return null;
  const whole = BigInt(wholeRaw || "0");
  const frac = (fracRaw + "0".repeat(DRK_DECIMALS)).slice(0, DRK_DECIMALS);
  const atomic = whole * 10n ** BigInt(DRK_DECIMALS) + BigInt(frac || "0");
  if (atomic <= 0n || atomic > max) return null;
  return atomic;
}

/** Decimal integer from Tauri. Atomic balances cross IPC as strings so they
 *  stay exact past `Number.MAX_SAFE_INTEGER`. */
export function parseAtomicDecimal(raw: string | bigint): bigint | null {
  if (typeof raw === "bigint") return raw;
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  return BigInt(trimmed);
}

export function formatDrkAtomic(atomic: number | bigint): string {
  const v = typeof atomic === "bigint" ? atomic : BigInt(Math.trunc(atomic));
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const scale = 10n ** BigInt(DRK_DECIMALS);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(DRK_DECIMALS, "0").replace(/0+$/, "");
  const body = frac.length ? `${whole.toString()}.${frac}` : whole.toString();
  return neg ? `-${body}` : body;
}

/** "+12.5 DRK" or "-0.0542 DRK"; "" when a transaction moved no DRK. */
export function formatNetDrk(atomic: string | undefined): string {
  if (!atomic || !/^-?\d+$/.test(atomic)) return "";
  const net = BigInt(atomic);
  if (net === 0n) return "";
  return `${net > 0n ? "+" : ""}${formatDrkAtomic(net)} DRK`;
}

export function isValidDrkAmount(amount: string): boolean {
  return parseDrkAtomic(amount) !== null;
}

/** An amount of the token with this id, or of DRK without one. */
export function parseTokenAtomic(amount: string, tokenId: string | null | undefined): bigint | null {
  return parseDrkAtomic(amount, isNativeTokenId(tokenId) ? MAX_DRK_ATOMIC : MAX_TOKEN_ATOMIC);
}

export type SendBalanceCode =
  | "insufficient_drk_amount_and_fee"
  | "unknown_token"
  | "insufficient_token"
  | "insufficient_drk_fee";

export type SendBalance = { ok: true } | { ok: false; code: SendBalanceCode };

export const NATIVE_DRK_TOKEN_ID = "241vANigf1Cy3ytjM1KHXiVECxgxdK4yApddL8KcLssb";

export function isNativeTokenId(tokenId: string | null | undefined): boolean {
  const id = tokenId?.trim() ?? "";
  return !id || id.toUpperCase() === "DRK" || id === NATIVE_DRK_TOKEN_ID;
}

/** Same rule as Android: an unknown token id is not DRK, and a custom token
 *  still needs a separate DRK balance for the fee. */
export function evaluateSendBalance(input: {
  amountAtomic: bigint;
  tokenId: string;
  tokenLabel?: string | null;
  tokenAtomic: bigint | null;
  drkAtomic: bigint;
  feeAtomic: bigint;
}): SendBalance {
  const tokenId = input.tokenId.trim();
  if (isNativeTokenId(tokenId)) {
    const required = input.amountAtomic + input.feeAtomic;
    if (input.drkAtomic < required) {
      return { ok: false, code: "insufficient_drk_amount_and_fee" };
    }
    return { ok: true };
  }
  if (input.tokenAtomic === null) {
    return { ok: false, code: "unknown_token" };
  }
  if (input.tokenAtomic < input.amountAtomic) {
    return { ok: false, code: "insufficient_token" };
  }
  if (input.drkAtomic < input.feeAtomic) {
    return { ok: false, code: "insufficient_drk_fee" };
  }
  return { ok: true };
}
