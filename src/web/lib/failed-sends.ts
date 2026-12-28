import type { TxRecord } from "./api.ts";

/** Failed sends the person was already told about, as transaction hashes. */
export const SEEN_FAILED_SENDS_KEY = "nh.wallet.seenFailedSends";
const MAX_SEEN = 200;

/** The wallet gave up on this payment: no block has it, and its coins are free again. */
export function isFailedSend(tx: Pick<TxRecord, "status">): boolean {
  return tx.status === "Failed";
}

/** The next failed send to tell the person about, oldest first. `txs` has the newest first. */
export function nextFailedSend(txs: TxRecord[], seen: ReadonlySet<string>): TxRecord | undefined {
  return txs.filter((tx) => isFailedSend(tx) && !seen.has(tx.txHash)).at(-1);
}

export function loadSeenFailedSends(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SEEN_FAILED_SENDS_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveSeenFailedSends(seen: Iterable<string>) {
  try {
    localStorage.setItem(SEEN_FAILED_SENDS_KEY, JSON.stringify([...seen].slice(-MAX_SEEN)));
  } catch {
    /* Without storage the notice comes back after a restart. */
  }
}

/** The core ends an error with these words when the transaction was handed over and the answer was
 * lost. To send again at once could pay twice. */
export function mayStillLand(error: string): boolean {
  return error.toLowerCase().includes("may still go through");
}
