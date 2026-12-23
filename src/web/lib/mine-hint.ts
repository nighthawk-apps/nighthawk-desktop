/*
 * What to tell a person when mining does not work, read from the end of the
 * xmrig log and from the error of the last action.
 */

export type MineHint =
  | "mine.hint_invalid_wallet"
  | "mine.hint_stratum_refused"
  | "mine.hint_xmrig_missing"
  | "mine.hint_unlock_wallet";

/** One log line or error text: a problem, "ok" when mining works, or null. */
function readLine(line: string): MineHint | "ok" | null {
  const s = line.toLowerCase();
  if (/new job from|accepted \(/.test(s)) return "ok";
  // darkfid: "Request recipient wallet address prefix is invalid" and the like.
  if (/request [a-z ]*(wallet|login)[a-z ]* is (invalid|missing)/.test(s) || s.includes("wallet configuration is invalid")) {
    return "mine.hint_invalid_wallet";
  }
  if (/connection refused|connect error|read error|no active pools|connection timed out/.test(s)) {
    return "mine.hint_stratum_refused";
  }
  if (/failed to start xmrig|bundled xmrig|not a known nighthawk build|no such file/.test(s)) {
    return "mine.hint_xmrig_missing";
  }
  if (s.includes("unlock wallet")) return "mine.hint_unlock_wallet";
  return null;
}

/** The newest line decides, so a problem that is over leaves no hint. */
export function mineErrorHint(log: string, err: string): MineHint | "" {
  for (const line of [...log.split("\n"), ...err.split("\n")].reverse()) {
    const found = readLine(line);
    if (found) return found === "ok" ? "" : found;
  }
  return "";
}
