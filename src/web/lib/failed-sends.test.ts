import {
  SEEN_FAILED_SENDS_KEY,
  loadSeenFailedSends,
  mayStillLand,
  nextFailedSend,
  saveSeenFailedSends,
} from "./failed-sends.ts";
import type { TxRecord } from "./api.ts";

function same(actual: unknown, expected: unknown, what: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: ${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`);
  }
}

const tx = (txHash: string, status: string): TxRecord => ({
  txHash,
  status,
  height: -1,
  timestamp: 0,
  summary: "Money: Transfer",
});

// "Reverted" is a payment a reorg took out of its block. The next blocks hold it again.
const txs = [tx("e", "Broadcasted"), tx("d", "Failed"), tx("c", "Reverted"), tx("b", "Failed"), tx("a", "Confirmed")];
same(nextFailedSend(txs, new Set())?.txHash, "b", "the oldest comes first");
same(nextFailedSend(txs, new Set(["b"]))?.txHash, "d", "then the next one");
same(nextFailedSend(txs, new Set(["b", "d"]))?.txHash, undefined, "each one is told once");

const lost = "Timed out. The payment may still go through. Check your history before you send it again.";
same(mayStillLand(lost), true, "a second payment could pay twice");
same(mayStillLand("Not enough DRK"), false, "nothing was sent");

const stored = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  },
});
same([...loadSeenFailedSends()], [], "nothing stored");
saveSeenFailedSends(["b", "d"]);
same([...loadSeenFailedSends()], ["b", "d"], "kept over a restart");
stored.set(SEEN_FAILED_SENDS_KEY, "{broken");
same([...loadSeenFailedSends()], [], "broken storage");
console.log("failed-sends tests passed");
