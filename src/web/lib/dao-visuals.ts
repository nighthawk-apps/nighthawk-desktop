/*
 * What the DAO pictures show, without the drawing: the star sign of a DAO, how
 * a vote stands, and what waits for this member. Android (`DaoVisuals.kt`) and
 * iOS (`DaoVisuals.swift`) compute the same values; the tests share vectors.
 */

import {
  WINDOW_SECONDS,
  parsePayment,
  type ProposalPhase,
} from "./dao-governance.ts";

/* ── Star sign ───────────────────────────────────────────────────────────
 * Every DAO gets a small constellation computed from its id. It is the same on
 * every device, so a member can tell two DAOs with one name apart. */

export interface Star {
  /** Position in a unit square, 0 to 1. */
  x: number;
  y: number;
}

export interface StarSign {
  stars: Star[];
  /** Pairs of star indexes joined by a line. */
  lines: [number, number][];
  /** Index of the brightest star. */
  bright: number;
}

/** FNV-1a over the id, then xorshift32: 32-bit steps every platform repeats exactly. */
function numbers(id: string): () => number {
  let state = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) state = Math.imul(state ^ id.charCodeAt(i), 0x01000193) >>> 0;
  if (state === 0) state = 1;
  return () => {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    return state;
  };
}

export function starSign(id: string): StarSign {
  const next = numbers(id);
  const count = 5 + (next() % 4);
  const stars: Star[] = [];
  for (let i = 0; i < count; i++) {
    const turn = (i + ((next() % 100) / 100 - 0.5) * 0.7) / count;
    const radius = 0.18 + ((next() % 100) / 100) * 0.26;
    stars.push({
      x: 0.5 + radius * Math.sin(turn * 2 * Math.PI),
      y: 0.5 - radius * Math.cos(turn * 2 * Math.PI),
    });
  }
  // An open line through the stars, with one branch across.
  const lines: [number, number][] = [];
  for (let i = 0; i + 1 < count; i++) lines.push([i, i + 1]);
  lines.push([next() % 2, 3 + (next() % (count - 3))]);
  return { stars, lines, bright: next() % count };
}

/* ── How a vote stands ───────────────────────────────────────────────── */

export interface DaoTally {
  yesDisplay: string;
  noDisplay: string;
  quorumDisplay: string;
  missingDisplay: string;
  yesPercent: number;
  neededPercent: number;
  turnoutPercent: number;
  passing: boolean;
  passingEarly: boolean;
  ownVote: boolean | null;
  ownVotePending: boolean;
}

export type Standing =
  /** Not on chain yet, or paid: there is no result to show. */
  | "none"
  /** The wallet does not hold the key that reads votes. */
  | "hidden"
  | "no-votes"
  /** Fewer votes than the quorum. */
  | "short"
  | "passing"
  | "behind"
  | "passed"
  | "failed";

export function standing(phase: ProposalPhase, tally: DaoTally | null | undefined): Standing {
  if (phase.kind === "pending" || phase.kind === "paid") return "none";
  if (!tally) return "hidden";
  if (phase.kind === "ended") return tally.passing ? "passed" : "failed";
  if (tally.passing) return "passing";
  if (tally.yesDisplay === "0" && tally.noDisplay === "0") return "no-votes";
  return tally.missingDisplay === "0" ? "behind" : "short";
}

export interface MemberKeys {
  canVote: boolean;
  canExec: boolean;
}

/** What this member can do next: cast a missing vote, or pay a proposal that passed. */
export function waitsFor(
  dao: MemberKeys,
  p: { summaryLine: string; tally?: DaoTally | null },
  phase: ProposalPhase,
): "vote" | "payout" | null {
  if (!p.tally) return null;
  if (phase.kind === "voting" && dao.canVote && p.tally.ownVote === null) return "vote";
  if (phase.kind === "ended" && dao.canExec && p.tally.passing && parsePayment(p.summaryLine)) return "payout";
  return null;
}

/** Whether to offer the payout. The network refuses it unless the vote passed. */
export function canPayOut(
  dao: MemberKeys,
  p: { summaryLine: string; tally?: DaoTally | null },
  phase: ProposalPhase,
): boolean {
  if (!dao.canExec || !p.tally || !parsePayment(p.summaryLine)) return false;
  if (phase.kind === "ended") return p.tally.passing;
  return phase.kind === "voting" && p.tally.passingEarly;
}

/* ── Voting clock ────────────────────────────────────────────────────── */

export const MAX_CLOCK_MARKS = 24;

/**
 * Marks around the dial, one for each 4-hour window up to 24, and how many are
 * still ahead. A window that has begun counts, so the last mark goes out only
 * when voting closes.
 */
export function clockMarks(
  durationWindows: number,
  phase: ProposalPhase,
): { marks: number; left: number } {
  const marks = Math.min(MAX_CLOCK_MARKS, Math.max(1, durationWindows));
  if (phase.kind === "pending") return { marks, left: marks };
  if (phase.kind !== "voting") return { marks, left: 0 };
  if (phase.secondsLeft === null) return { marks, left: marks };
  const share = phase.secondsLeft / (durationWindows * WINDOW_SECONDS);
  return { marks, left: Math.min(marks, Math.max(1, Math.ceil(share * marks))) };
}

/** The four steps of a proposal and the one it is at. */
export function pathStep(phase: ProposalPhase): 0 | 1 | 2 | 3 {
  switch (phase.kind) {
    case "pending":
      return 0;
    case "voting":
      return 1;
    case "ended":
      return 2;
    case "paid":
      return 3;
  }
}
