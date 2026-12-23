import { mineErrorHint } from "./mine-hint.ts";

function eq(actual: unknown, expected: unknown, what: string) {
  if (actual !== expected) {
    throw new Error(`${what}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

// Lines of a real xmrig 6.27.0 run against darkfid.
const BANNER = ` * DONATE       0%
 * POOL #1      127.0.0.1:18347 algo auto
 * COMMANDS     'h' hashrate, 'p' pause, 'r' resume, 's' results, 'c' connection`;
const WORKING = `[2026-12-23 16:34:24.926]  net      use pool 127.0.0.1:18347  127.0.0.1
[2026-12-23 16:34:24.926]  net      new job from 127.0.0.1:18347 diff 1 algo rx/0 height 1
[2026-12-23 16:34:27.725]  randomx  dataset ready (2799 ms)`;
const REFUSED = `[2026-12-23 16:30:00.000]  net      127.0.0.1:18347 connect error: "connection refused"`;
const BAD_ADDRESS = `[2026-12-23 16:32:03.824]  net      127.0.0.1:18347 error: "Request recipient wallet address prefix is invalid", code: -32303`;

eq(mineErrorHint(BANNER, ""), "", "the start banner names the 'c' connection key");
eq(mineErrorHint(`${BANNER}\n${WORKING}`, ""), "", "healthy mining");
eq(mineErrorHint(`${BANNER}\n${REFUSED}`, ""), "mine.hint_stratum_refused", "node down");
eq(mineErrorHint(`${BANNER}\n${REFUSED}\n${WORKING}`, ""), "", "node came back");
eq(mineErrorHint(`${WORKING}\n${REFUSED}`, ""), "mine.hint_stratum_refused", "node went away");
eq(mineErrorHint(`${BANNER}\n${BAD_ADDRESS}`, ""), "mine.hint_invalid_wallet", "address of another network");
eq(mineErrorHint("", "Request wallet configuration is invalid"), "mine.hint_invalid_wallet", "configuration");
eq(mineErrorHint(WORKING, "failed to start xmrig: not found"), "mine.hint_xmrig_missing", "error beats an old log");
eq(mineErrorHint("", "unlock wallet first"), "mine.hint_unlock_wallet", "locked");

console.log("mine-hint tests passed");
