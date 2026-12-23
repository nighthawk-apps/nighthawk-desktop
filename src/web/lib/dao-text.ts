/* Plain-language DAO text shared by the DAO screen and its transaction flow. */

import { getLocale, t } from "../i18n";
import type { DaoProposalSummary, DaoSummary } from "./api";
import {
  closeHeightIfProposedAfter,
  durationOfSeconds,
  durationOfWindows,
  parsePayment,
  tokenLabel,
  trimDecimal,
  votingSecondsIfProposedAfter,
  type ProposalPhase,
  type TokenAliases,
  type TreasuryNote,
} from "./dao-governance";

function durationParts(d: { days: number; hours: number }): string {
  const hours = (n: number) => (n === 1 ? t("dao.hours_one") : t("dao.hours_many", { count: n }));
  const days = (n: number) => (n === 1 ? t("dao.days_one") : t("dao.days_many", { count: n }));
  if (d.days === 0) return hours(Math.max(1, d.hours));
  if (d.hours === 0) return days(d.days);
  return t("dao.days_hours", { days: days(d.days), hours: hours(d.hours) });
}

/** Back arrow that points the way back in RTL locales too. */
export function backArrow(): string {
  return document.documentElement.dir === "rtl" ? "→" : "←";
}

/** "3 days", "1 day 4 hours", "8 hours". */
export function windowsText(windows: number): string {
  return durationParts(durationOfWindows(windows));
}

/** "Closes in about 22 hours, at block 840" for a proposal sent now, or null without a chain tip. */
export function closesText(tip: number | null, windows: number): string | null {
  if (tip === null || tip <= 0) return null;
  const block = closeHeightIfProposedAfter(tip, windows);
  const seconds = votingSecondsIfProposedAfter(tip, windows);
  if (seconds < 3_600) return t("dao.closes_soon", { block });
  return t("dao.closes_in", { time: durationParts(durationOfSeconds(seconds)), block });
}

export function phaseTitle(phase: ProposalPhase): string {
  switch (phase.kind) {
    case "pending":
      return t("dao.waiting_network");
    case "voting":
      return t("dao.voting_now");
    case "ended":
      return t("dao.voting_ended");
    case "paid":
      return t("dao.paid");
  }
}

export function phaseDetail(phase: ProposalPhase): string {
  switch (phase.kind) {
    case "pending":
      return t("dao.phase_pending_detail");
    case "voting":
      return phase.secondsLeft === null
        ? t("dao.phase_voting_unknown")
        : t("dao.phase_voting_detail", { time: durationParts(durationOfSeconds(phase.secondsLeft)) });
    case "ended":
      return t("dao.phase_ended_detail");
    case "paid":
      return t("dao.phase_paid_detail");
  }
}

/** "Pay 2.5 DRK", or "1 payment · 7db3Bx…" when this wallet cannot read the transfer. */
export function paymentTitle(p: DaoProposalSummary, aliases: TokenAliases): string {
  const pay = parsePayment(p.summaryLine);
  return pay
    ? t("dao.pay_title", { amount: trimDecimal(pay.amount), token: tokenLabel(aliases, pay.tokenId) })
    : `${t("dao.one_payment")} · ${p.proposalBullaB58.slice(0, 6)}…`;
}

/** "You can propose, vote and pay out", or "View only". */
export function roleSummary(dao: DaoSummary): string {
  const roles = [
    dao.canPropose ? t("dao.role_propose") : null,
    dao.canVote ? t("dao.role_vote") : null,
    dao.canExec ? t("dao.role_pay") : null,
  ].filter((r): r is string => r !== null);
  if (!roles.length) return t("dao.view_only");
  let list = roles.join(", ");
  try {
    list = new Intl.ListFormat(getLocale(), { type: "conjunction" }).format(roles);
  } catch {
    /* older runtimes: comma list */
  }
  return t("dao.you_can", { roles: list });
}

/** "Quorum 1 · passes at 51% yes". */
export function rulesSummary(dao: DaoSummary): string {
  return t("dao.rules_summary", {
    quorum: dao.quorumDisplay,
    percent: Math.round(dao.approvalRatioPercent),
  });
}

export function treasuryNoteText(note: TreasuryNote): string {
  switch (note.kind) {
    case "empty":
      return t("dao.treasury_empty");
    case "pending":
      return t("dao.treasury_pending");
    case "noKey":
      return t("dao.treasury_no_key");
    case "text":
      return note.text;
  }
}
