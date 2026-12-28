/*
 * DAO helpers shared by the DAO screen and its transaction flow. Same rules as
 * the Android and iOS apps: voting clock, proposal phase, treasury parsing,
 * token names and the stepped transaction flow state.
 */

import { getLocale } from "../i18n/index.ts";
import { isNativeTokenId, MAX_TOKEN_ATOMIC } from "./amount.ts";
import { addressLooksValid } from "./payment-uri.ts";

/* ── Voting clock ─────────────────────────────────────────────────────────
 * DarkFi's DAO contract counts voting time in block windows of 4 hours. The
 * wallet does not report the block target, so DarkFi's 120 s target is
 * assumed and times derived from it are estimates. */

export const BLOCK_TARGET_SECONDS = 120;
export const WINDOW_SECONDS = 14_400;
export const BLOCKS_PER_WINDOW = WINDOW_SECONDS / BLOCK_TARGET_SECONDS;

/** Voting lengths offered when proposing, in windows: 4 hours, 1 day, 3 days, 1 week. */
export const DURATION_PRESETS = [1, 6, 18, 42] as const;
export const DEFAULT_WINDOWS = 18;
export const MAX_WINDOWS = 540;

export function blockWindow(height: number): number {
  return Math.floor((height * BLOCK_TARGET_SECONDS) / WINDOW_SECONDS);
}

export interface ProposalTiming {
  creationBlockwindow: number;
  durationBlockwindows: number;
}

/** First block height after voting closes. */
export function votingEndHeight(p: ProposalTiming): number {
  return (p.creationBlockwindow + p.durationBlockwindows) * BLOCKS_PER_WINDOW;
}

/** Whole days and leftover hours, for "3 days", "1 day 4 hours", "8 hours". */
export function durationOfSeconds(seconds: number): { days: number; hours: number } {
  const totalHours = Math.floor(Math.max(0, seconds) / 3_600);
  return { days: Math.floor(totalHours / 24), hours: totalHours % 24 };
}

export function durationOfWindows(windows: number): { days: number; hours: number } {
  return durationOfSeconds(windows * WINDOW_SECONDS);
}

/**
 * First block height after voting closes for a proposal mined in the block
 * after `tip`. The chain counts windows from the start of the window that
 * block falls in, not from the block itself.
 */
export function closeHeightIfProposedAfter(tip: number, windows: number): number {
  return (blockWindow(tip + 1) + windows) * BLOCKS_PER_WINDOW;
}

/** Voting time a proposal mined in the block after `tip` really gets, in seconds. */
export function votingSecondsIfProposedAfter(tip: number, windows: number): number {
  return Math.max(0, closeHeightIfProposedAfter(tip, windows) - (tip + 1)) * BLOCK_TARGET_SECONDS;
}

/* ── Proposal phase ─────────────────────────────────────────────────────── */

export interface ProposalLike extends ProposalTiming {
  mintHeight: number;
  isExecuted: boolean;
}

export type ProposalPhase =
  /** The propose transaction is not on chain yet. */
  | { kind: "pending" }
  /** Members can vote. `secondsLeft` is null when the chain tip is unknown. */
  | { kind: "voting"; secondsLeft: number | null }
  /** Voting has closed and the treasury has not paid. */
  | { kind: "ended" }
  | { kind: "paid" };

/** Where a proposal stands, as seen by the block after `tip`. Heights below 1 mean "not on chain". */
export function proposalPhase(p: ProposalLike, tip: number | null): ProposalPhase {
  if (p.isExecuted) return { kind: "paid" };
  if (p.mintHeight <= 0) return { kind: "pending" };
  if (tip === null || tip <= 0) return { kind: "voting", secondsLeft: null };
  const next = tip + 1;
  if (blockWindow(next) >= p.creationBlockwindow + p.durationBlockwindows) return { kind: "ended" };
  const blocksLeft = Math.max(0, votingEndHeight(p) - next);
  return { kind: "voting", secondsLeft: blocksLeft * BLOCK_TARGET_SECONDS };
}

/* ── Payment in a proposal summary ──────────────────────────────────────── */

export interface DaoPayment {
  amount: string;
  tokenId: string;
  recipientPrefix: string;
}

/** The payout a transfer proposal commits to: "<status> · Pay <amount> <token> to <address prefix>…". */
export function parsePayment(summaryLine: string): DaoPayment | null {
  const start = summaryLine.indexOf("Pay ");
  if (start < 0) return null;
  const words = summaryLine.slice(start + 4).trim().split(" ");
  if (words.length < 4 || words[2] !== "to") return null;
  return { amount: words[0], tokenId: words[1], recipientPrefix: words[3].replace(/…$/, "") };
}

/* ── Token names ────────────────────────────────────────────────────────── */

export const NATIVE = "DRK";

export type TokenAliases = Record<string, string>;

/** DRK, an alias the wallet knows, or a shortened token id. */
export function tokenLabel(aliases: TokenAliases, tokenId: string): string {
  const id = tokenId.trim();
  if (isNativeTokenId(id)) return NATIVE;
  const alias = aliases[id];
  // Another token must not pass as DRK.
  if (alias && alias.trim().toUpperCase() !== NATIVE) return alias;
  return id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;
}

export function tokenAliasesFrom(
  balances: { tokenId: string; displayLabel: string | null }[],
  authorities: { tokenId: string; alias: string | null }[],
): TokenAliases {
  const aliases: TokenAliases = {};
  for (const b of balances) if (b.displayLabel?.trim()) aliases[b.tokenId] = b.displayLabel.trim();
  for (const a of authorities) if (a.alias?.trim()) aliases[a.tokenId] = a.alias.trim();
  return aliases;
}

/* ── Treasury ───────────────────────────────────────────────────────────── */

/** One token the treasury holds. `token` is the alias or id `dao_treasury` prints; propose accepts it. */
export interface TreasuryBalance {
  amount: string;
  token: string;
}

export type TreasuryNote = { kind: "empty" } | { kind: "pending" } | { kind: "noKey" } | { kind: "text"; text: string };

export interface DaoTreasury {
  balances: TreasuryBalance[];
  note: TreasuryNote | null;
}

/** `dao_treasury` output: one "<amount> <token>" line per token, or a status sentence. */
export function parseTreasury(text: string): DaoTreasury {
  const balances: TreasuryBalance[] = [];
  for (const line of text.split("\n").filter((l) => l.trim())) {
    const trimmed = line.trim();
    const space = trimmed.indexOf(" ");
    const amount = space > 0 ? trimmed.slice(0, space) : "";
    if (space < 0 || !/^\d+(\.\d+)?$/.test(amount)) {
      const sentence = text.trim();
      // blackhawk reports these two states with fixed English sentences.
      let note: TreasuryNote = { kind: "text", text: sentence };
      if (sentence.startsWith("Waiting for the group")) note = { kind: "pending" };
      if (sentence.startsWith("No key to see the treasury")) note = { kind: "noKey" };
      return { balances: [], note };
    }
    if (/[1-9]/.test(amount)) balances.push({ amount: trimDecimal(amount), token: trimmed.slice(space + 1).trim() });
  }
  return { balances, note: balances.length ? null : { kind: "empty" } };
}

/* ── DAO list ───────────────────────────────────────────────────────────── */

/** A DAO the scanner saw on chain whose file this wallet has not imported. */
export function isUnimported(dao: {
  govTokenId: string;
  canPropose: boolean;
  canVote: boolean;
  canExec: boolean;
}): boolean {
  return dao.govTokenId === "unknown" && !dao.canPropose && !dao.canVote && !dao.canExec;
}

/* ── Amounts and addresses ──────────────────────────────────────────────── */

export const DAO_AMOUNT_DECIMALS = 8;

/** "12.50000000" → "12.5", "007" → "7". Non-decimals come back unchanged. */
export function trimDecimal(value: string): string {
  if (!/^\d+(\.\d+)?$/.test(value)) return value;
  const [whole, frac = ""] = value.split(".");
  const w = whole.replace(/^0+(?=\d)/, "");
  const f = frac.replace(/0+$/, "");
  return f ? `${w}.${f}` : w;
}

function writesDecimalComma(locale: string): boolean {
  const parts = new Intl.NumberFormat(locale).formatToParts(1.5);
  return parts.some((p) => p.type === "decimal" && p.value === ",");
}

/**
 * What the user typed as a plain positive decimal with at most 8 places, or null.
 * A comma is a decimal comma, except in "1,000": that is refused, because it means
 * one thousand to one reader and one to another. So is "1.000" in a language that
 * writes the decimal comma.
 */
export function positiveAmount(raw: string, locale: string = getLocale()): string | null {
  const typed = raw.trim();
  // "0,125" cannot be a thousand, "0,123,456" is not a number.
  if (/^(?!0,\d{3}$)\d+(,\d{3})+$/.test(typed)) return null;
  if (/^[1-9]\d{0,2}\.\d{3}$/.test(typed) && writesDecimalComma(locale)) return null;
  const value = typed.replace(",", ".");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(value)) return null;
  if ((value.split(".")[1] ?? "").length > DAO_AMOUNT_DECIMALS) return null;
  const plain = trimDecimal(value.startsWith(".") ? `0${value}` : value.replace(/\.$/, ""));
  if (!/[1-9]/.test(plain) || units(plain) > MAX_TOKEN_ATOMIC) return null;
  return plain;
}

/** Fixed-point units for comparing amounts without floating point. */
function units(plain: string): bigint {
  const [whole, frac = ""] = plain.split(".");
  return BigInt(whole || "0") * 10n ** 8n + BigInt((frac + "00000000").slice(0, 8) || "0");
}

export function amountGreater(a: string, b: string): boolean {
  return units(a) > units(b);
}

/* ── Transaction flow ─────────────────────────────────────────────────────
 * Step-by-step DAO transaction, shaped like the send flow: enter details →
 * review → broadcast → result. Nothing is broadcast before the review step. */

export type DaoTxKind = "propose" | "fund" | "vote" | "exec" | "create";

export type DaoTxStep =
  | "amount"
  | "recipient"
  | "duration"
  | "details"
  | "rules"
  | "review"
  | "sending"
  | "success"
  | "failed";

/** A token the amount step offers. `tokenArg` is what the wallet takes; null is native DRK. */
export interface TokenChoice {
  tokenArg: string | null;
  label: string;
  available: string | null;
}

export interface DaoTxFlowState {
  kind: DaoTxKind;
  step: DaoTxStep;
  voteYes: boolean;
  tokens: TokenChoice[];
  tokenArg: string;
  tokenLabel: string;
  treasuryNote: TreasuryNote | null;
  amountInput: string;
  recipient: string;
  durationWindows: number;
  name: string;
  governanceToken: string;
  yesSharePercent: string;
  quorum: string;
  proposerMinimum: string;
  earlyQuorum: string;
}

export function flowSteps(kind: DaoTxKind): DaoTxStep[] {
  switch (kind) {
    case "propose":
      return ["amount", "recipient", "duration", "review"];
    case "fund":
      return ["amount", "review"];
    case "vote":
    case "exec":
      return ["review"];
    case "create":
      return ["details", "rules", "review"];
  }
}

export function newFlow(kind: DaoTxKind, init: Partial<DaoTxFlowState> = {}): DaoTxFlowState {
  return {
    kind,
    step: flowSteps(kind)[0],
    voteYes: true,
    tokens: [],
    tokenArg: "",
    tokenLabel: NATIVE,
    treasuryNote: null,
    amountInput: "",
    recipient: "",
    durationWindows: DEFAULT_WINDOWS,
    name: "",
    governanceToken: "",
    yesSharePercent: "51",
    quorum: "1",
    proposerMinimum: "1",
    earlyQuorum: "",
    ...init,
  };
}

/** Two tokens can share a name, so the id decides. */
export function selectedToken(f: DaoTxFlowState): TokenChoice | null {
  return f.tokens.find((t) => (t.tokenArg ?? "") === f.tokenArg) ?? null;
}

/** Funding cannot exceed the wallet balance, a proposal cannot exceed what the treasury holds: drk refuses both. */
export function amountExceedsAvailable(f: DaoTxFlowState): boolean {
  const wanted = positiveAmount(f.amountInput);
  const have = selectedToken(f)?.available;
  if (!wanted) return false;
  if (!have) return f.kind === "propose";
  if (!/^\d+(\.\d+)?$/.test(have)) return false;
  return amountGreater(wanted, have);
}

/** Yes share as a ratio (51 → 0.51), or null outside 1–100. The DAO stores whole percents only. */
export function yesShare(f: DaoTxFlowState): number | null {
  const percent = positiveAmount(f.yesSharePercent);
  if (!percent || percent.includes(".") || amountGreater(percent, "100")) return null;
  return Number(percent) / 100;
}

export function quorumValue(f: DaoTxFlowState): string | null {
  return positiveAmount(f.quorum);
}

export function proposerValue(f: DaoTxFlowState): string | null {
  return positiveAmount(f.proposerMinimum);
}

/** Early pay-out quorum; blank uses the quorum. Below the quorum is refused. */
export function earlyValue(f: DaoTxFlowState): string | null {
  if (!f.earlyQuorum.trim()) return quorumValue(f);
  const early = positiveAmount(f.earlyQuorum);
  const base = quorumValue(f);
  if (!early || !base) return null;
  return amountGreater(base, early) ? null : early;
}

export function canContinue(f: DaoTxFlowState): boolean {
  switch (f.step) {
    case "amount":
      return positiveAmount(f.amountInput) !== null && !amountExceedsAvailable(f);
    case "recipient":
      return addressLooksValid(f.recipient);
    case "duration":
      return f.durationWindows > 0 && f.durationWindows <= MAX_WINDOWS;
    case "details":
      return f.name.trim() !== "" && f.governanceToken.trim() !== "";
    case "rules":
      return [yesShare(f), quorumValue(f), proposerValue(f), earlyValue(f)].every((v) => v !== null);
    default:
      return false;
  }
}

export function isFirstStep(f: DaoTxFlowState): boolean {
  return flowSteps(f.kind)[0] === f.step;
}

/** The next input step, or the same state when input is missing or there is none. */
export function nextStep(f: DaoTxFlowState): DaoTxFlowState {
  if (!canContinue(f)) return f;
  const order = flowSteps(f.kind);
  const i = order.indexOf(f.step);
  return i >= 0 && i < order.length - 1 ? { ...f, step: order[i + 1] } : f;
}

/** The previous input step; null means close. Ignored while sending or after success. */
export function previousStep(f: DaoTxFlowState): DaoTxFlowState | null {
  if (f.step === "sending" || f.step === "success") return f;
  if (f.step === "failed") return { ...f, step: "review" };
  const order = flowSteps(f.kind);
  const i = order.indexOf(f.step);
  return i > 0 ? { ...f, step: order[i - 1] } : null;
}

/** Proposal tokens: what the treasury holds, with DRK always offered. */
export function treasuryChoices(treasury: DaoTreasury, aliases: TokenAliases): TokenChoice[] {
  const held = treasury.balances.map((b) => ({
    tokenArg: isNativeTokenId(b.token) ? null : b.token,
    label: tokenLabel(aliases, b.token),
    available: b.amount,
  }));
  return held.some((c) => c.tokenArg === null)
    ? held
    : [{ tokenArg: null, label: NATIVE, available: null }, ...held];
}
