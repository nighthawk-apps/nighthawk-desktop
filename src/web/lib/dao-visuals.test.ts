import { canPayOut, clockMarks, standing, starSign, waitsFor, type DaoTally } from "./dao-visuals.ts";

function eq(actual: unknown, expected: unknown, what: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

const tally = (over: Partial<DaoTally> = {}): DaoTally => ({
  yesDisplay: "3",
  noDisplay: "1",
  quorumDisplay: "4",
  missingDisplay: "0",
  yesPercent: 75,
  neededPercent: 60,
  turnoutPercent: 100,
  passing: true,
  passingEarly: false,
  ownVote: null,
  ownVotePending: false,
  ...over,
});
const voting = { kind: "voting", secondsLeft: 3_600 } as const;
const ended = { kind: "ended" } as const;
const pay = { summaryLine: "Open · Pay 2.5 DRK to abcdef…" };
const member = { canVote: true, canExec: true };

// The same id draws the same sign on every platform. Android and iOS test these numbers too.
const rounded = (id: string) => {
  const sign = starSign(id);
  return [sign.stars.map((s) => [Math.round(s.x * 1000), Math.round(s.y * 1000)]), sign.lines, sign.bright];
};
const VECTOR_ID = "AWnAra8wXPxKfJ6qBqXt3Kto83RLCrC32wWZCZUMfwgy";
eq(
  rounded(VECTOR_ID),
  [
    [[467, 82], [877, 478], [715, 785], [377, 799], [230, 377]],
    [[0, 1], [1, 2], [2, 3], [3, 4], [0, 3]],
    3,
  ],
  "the sign the phones draw",
);
if (JSON.stringify(rounded(VECTOR_ID)) === JSON.stringify(rounded(`${VECTOR_ID.slice(0, -1)}z`))) {
  throw new Error("one other letter must give another sign");
}
for (const id of ["", "a", VECTOR_ID, "EHNBPkxnDHEVbGDjJ4yWJatgQif2VM2r2sZMWNpTJB2i"]) {
  const { stars, lines, bright } = starSign(id);
  if (stars.length < 5 || stars.length > 8 || bright >= stars.length) throw new Error(`sign of "${id}"`);
  if (stars.some((s) => s.x < 0.05 || s.x > 0.95 || s.y < 0.05 || s.y > 0.95)) throw new Error("star outside");
  if (lines.some(([a, b]) => a === b || b >= stars.length)) throw new Error("line without a star");
}

eq(standing({ kind: "pending" }, tally()), "none", "not on chain");
eq(standing({ kind: "paid" }, tally()), "none", "paid");
eq(standing(voting, null), "hidden", "no votes key");
const nobody = tally({ yesDisplay: "0", noDisplay: "0", missingDisplay: "4", passing: false });
eq(standing(voting, nobody), "no-votes", "nobody voted");
eq(standing(voting, tally({ missingDisplay: "2", passing: false })), "short", "under quorum");
eq(standing(voting, tally({ passing: false })), "behind", "too few yes votes");
eq(standing(voting, tally()), "passing", "ahead");
eq(standing(ended, tally()), "passed", "passed");
eq(standing(ended, nobody), "failed", "nobody voted in time");

eq(waitsFor(member, { ...pay, tally: tally() }, voting), "vote", "vote missing");
eq(waitsFor(member, { ...pay, tally: tally({ ownVote: false }) }, voting), null, "voted no");
eq(waitsFor({ canVote: false, canExec: true }, { ...pay, tally: tally() }, voting), null, "not a voter");
eq(waitsFor(member, { ...pay, tally: tally() }, ended), "payout", "ready to pay");
eq(waitsFor(member, { summaryLine: "Open · 1 payment · Club", tally: tally() }, ended), null, "payment details missing");
eq(waitsFor(member, { ...pay, tally: tally({ passing: false }) }, ended), null, "did not pass");

eq(canPayOut(member, { ...pay, tally: tally() }, voting), false, "early quorum not reached");
eq(canPayOut(member, { ...pay, tally: tally({ passingEarly: true }) }, voting), true, "early");
eq(canPayOut(member, { ...pay, tally: tally() }, ended), true, "after voting");
eq(canPayOut(member, { ...pay, tally: tally({ passing: false }) }, ended), false, "lost");
eq(canPayOut({ canVote: true, canExec: false }, { ...pay, tally: tally() }, ended), false, "no key");

eq(clockMarks(18, { kind: "voting", secondsLeft: 18 * 14_400 }), { marks: 18, left: 18 }, "just opened");
eq(clockMarks(18, { kind: "voting", secondsLeft: 14_400 + 1 }), { marks: 18, left: 2 }, "a begun window counts");
eq(clockMarks(1, { kind: "voting", secondsLeft: 60 }), { marks: 1, left: 1 }, "last minutes");
eq(clockMarks(42, { kind: "voting", secondsLeft: 21 * 14_400 }), { marks: 24, left: 12 }, "a week");
eq(clockMarks(18, { kind: "voting", secondsLeft: null }), { marks: 18, left: 18 }, "tip unknown");
eq(clockMarks(18, ended), { marks: 18, left: 0 }, "closed");

console.log("dao-visuals tests passed");
