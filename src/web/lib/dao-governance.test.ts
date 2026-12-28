import {
  blockWindow,
  canContinue,
  closeHeightIfProposedAfter,
  durationOfWindows,
  earlyValue,
  isUnimported,
  newFlow,
  nextStep,
  parsePayment,
  parseTreasury,
  positiveAmount,
  previousStep,
  proposalPhase,
  selectedToken,
  tokenAliasesFrom,
  tokenLabel,
  treasuryChoices,
  votingEndHeight,
  votingSecondsIfProposedAfter,
  yesShare,
} from "./dao-governance.ts";
import { NATIVE_DRK_TOKEN_ID } from "./amount.ts";

function eq(actual: unknown, expected: unknown, what: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

// Voting clock: a window is 120 blocks of 120 s.
eq(blockWindow(119), 0, "window before 120");
eq(blockWindow(120), 1, "window at 120");
const proposal = {
  creationBlockwindow: 800,
  durationBlockwindows: 18,
  mintHeight: 96_000,
  isExecuted: false,
};
eq(votingEndHeight(proposal), 98_160, "end height");
eq(durationOfWindows(18), { days: 3, hours: 0 }, "18 windows");
eq(durationOfWindows(7), { days: 1, hours: 4 }, "7 windows");
// The chain counts voting windows from the start of the proposal's window.
eq(closeHeightIfProposedAfter(118, 1), 120, "mined at 119 closes a block later");
eq(closeHeightIfProposedAfter(119, 1), 240, "mined at 120 gets a full window");
eq(closeHeightIfProposedAfter(123, 6), 840, "one day from block 124");
eq(votingSecondsIfProposedAfter(118, 1), 120, "late in a window");
eq(votingSecondsIfProposedAfter(119, 1), 14_400, "start of a window");

// Phase from the chain tip, judged at the next block.
eq(proposalPhase({ ...proposal, mintHeight: -1 }, 96_000), { kind: "pending" }, "unconfirmed");
eq(proposalPhase(proposal, null), { kind: "voting", secondsLeft: null }, "unknown tip");
eq(proposalPhase(proposal, 96_000), { kind: "voting", secondsLeft: 2_159 * 120 }, "voting");
eq(proposalPhase(proposal, 98_158), { kind: "voting", secondsLeft: 120 }, "last block");
eq(proposalPhase(proposal, 98_159), { kind: "ended" }, "ended");
eq(proposalPhase({ ...proposal, isExecuted: true }, 96_000), { kind: "paid" }, "paid");

// Payment summary.
eq(
  parsePayment("Open · Pay 2.5 DRK to abcdef…"),
  { amount: "2.5", tokenId: "DRK", recipientPrefix: "abcdef" },
  "payment",
);
eq(parsePayment("Open · 3 calls"), null, "no payment");
eq(parsePayment("Pay 2.5 DRK abcdef"), null, "missing to");

// Token names.
const aliases = tokenAliasesFrom(
  [{ tokenId: "TokenIdAAAAAAAAAAAAAAAA", displayLabel: "GOV" }],
  [{ tokenId: "TokenIdBBBBBBBBBBBBBBBB", alias: "VOTE" }],
);
eq(tokenLabel(aliases, "TokenIdAAAAAAAAAAAAAAAA"), "GOV", "balance alias");
eq(tokenLabel(aliases, "TokenIdBBBBBBBBBBBBBBBB"), "VOTE", "authority alias");
eq(tokenLabel(aliases, "TokenIdCCCCCCCCCCCCCCCC"), "TokenI…CCCC", "short id");
eq(tokenLabel(aliases, NATIVE_DRK_TOKEN_ID), "DRK", "native id");
eq(tokenLabel(aliases, "drk"), "DRK", "native alias");

// Treasury.
eq(
  parseTreasury("12.50000000 DRK\n0 GOV\n3 VOTE\n"),
  { balances: [{ amount: "12.5", token: "DRK" }, { amount: "3", token: "VOTE" }], note: null },
  "treasury balances",
);
eq(parseTreasury("0 DRK"), { balances: [], note: { kind: "empty" } }, "empty treasury");
eq(
  parseTreasury("Waiting for the group to be confirmed on chain"),
  { balances: [], note: { kind: "pending" } },
  "pending treasury",
);
eq(
  parseTreasury("No key to see the treasury"),
  { balances: [], note: { kind: "noKey" } },
  "member without the treasury key",
);
eq(parseTreasury("Database locked"), { balances: [], note: { kind: "text", text: "Database locked" } }, "error text");
eq(
  treasuryChoices(parseTreasury("3 VOTE"), {}).map((c) => c.label),
  ["DRK", "VOTE"],
  "DRK always offered",
);

// Unimported DAOs.
const seen = { govTokenId: "unknown", canPropose: false, canVote: false, canExec: false };
eq(isUnimported(seen), true, "seen on chain");
eq(isUnimported({ ...seen, canVote: true }), false, "has a key");

// Amounts and addresses.
eq(positiveAmount(" 1,5 "), "1.5", "comma decimal");
eq(positiveAmount("0,125"), "0.125", "three places after a decimal comma");
eq(positiveAmount("1,000"), null, "one thousand or one");
eq(positiveAmount("01,000"), null, "leading-zero grouped thousands");
eq(positiveAmount("001,234"), null, "leading-zero grouped thousands (3 digits)");
eq(positiveAmount("0,123,456"), null, "leading-zero multi-group thousands");
eq(positiveAmount("12,345,678"), null, "grouped thousands");
eq(positiveAmount("0.000000001"), null, "nine decimals");
eq(positiveAmount("1.000000000"), null, "nine trailing-zero decimals");
eq(positiveAmount("0.100000000"), null, "nine trailing-zero decimals with digit");
eq(positiveAmount("0001,234"), null, "four-digit leading-zero comma grouping");
eq(positiveAmount("1000,000"), null, "four-digit comma grouping");
eq(positiveAmount("1.234,56"), null, "dot thousands with a decimal comma");
eq(positiveAmount("1.000", "de"), null, "a thousand in German");
eq(positiveAmount("1.000", "en"), "1", "one in English");
eq(positiveAmount("0.125", "de"), "0.125", "less than one in German");
eq(positiveAmount("1.0000", "de"), "1", "four places are no thousands");
eq(positiveAmount("92233720368.54775807"), "92233720368.54775807", "i64::MAX atomic units");
eq(positiveAmount("92233720368.54775808"), null, "above i64::MAX atomic units");
eq(positiveAmount("99999999999999999999"), null, "far above i64::MAX");
eq(positiveAmount("0"), null, "zero");
eq(positiveAmount(".5"), "0.5", "leading dot");
eq(positiveAmount("1e3"), null, "exponent");

// Token selection tracks unique tokenArg even when display aliases collide,
// and custom tokens aliased "DRK" are never mistaken for native DRK.
const posing = "7xKq3mZt5dVb8sNf2wRj9pLc4hGy6uEa1oTi";
eq(tokenLabel({ [posing]: " drk" }, posing), "7xKq3m…1oTi", "another token does not pass as DRK");
eq(
  treasuryChoices({ balances: [{ token: posing, amount: "5" }], note: null }, { [posing]: "DRK" })
    .map((c) => c.tokenArg)
    .join(),
  `,${posing}`,
  "DRK stays on offer next to a token that is named like it",
);
const dupTokens = [
  { tokenArg: "id-one", label: "GOV", available: "1" },
  { tokenArg: "id-two", label: "GOV", available: "9" },
];
eq(
  selectedToken(newFlow("fund", { tokens: dupTokens, tokenArg: "id-two", tokenLabel: "GOV" }))?.tokenArg,
  "id-two",
  "select second duplicate-alias token by tokenArg",
);
eq(
  selectedToken(newFlow("fund", { tokens: dupTokens, tokenArg: "id-two", tokenLabel: "GOV" }))?.available,
  "9",
  "use second duplicate-alias token balance",
);

// Flow: propose walks amount → recipient → duration → review.
let flow = newFlow("propose", { tokens: [{ tokenArg: null, label: "DRK", available: "1" }] });
eq(canContinue(flow), false, "empty amount");
flow = { ...flow, amountInput: "5" };
eq(canContinue(flow), false, "drk refuses a proposal above the treasury");
eq(canContinue(newFlow("propose", { amountInput: "1" })), false, "nothing to propose from an empty treasury");
flow = { ...flow, amountInput: "1" };
eq(canContinue(flow), true, "all of the treasury");
flow = nextStep(flow);
eq(flow.step, "recipient", "to recipient");
eq(nextStep(flow).step, "recipient", "blocked without an address");
flow = nextStep({ ...flow, recipient: "fRGoBKrJuxKutPqQVGu6Mpp94uEREg6yDG9MZponXoJ1KzMGEeSAtjxm" });
eq(flow.step, "duration", "to duration");
flow = nextStep(flow);
eq(flow.step, "review", "to review");
eq(nextStep(flow).step, "review", "review is the last input step");
eq(previousStep(flow)?.step, "duration", "back from review");
eq(previousStep(newFlow("propose")), null, "back from first step closes");
eq(previousStep({ ...flow, step: "sending" })?.step, "sending", "no back while sending");
eq(previousStep({ ...flow, step: "failed" })?.step, "review", "back from failure");

// Funding cannot exceed the wallet balance.
const fund = newFlow("fund", { tokens: [{ tokenArg: null, label: "DRK", available: "2" }], amountInput: "2.1" });
eq(canContinue(fund), false, "fund over balance");
eq(canContinue({ ...fund, amountInput: "2" }), true, "fund whole balance");

// Rules.
const create = newFlow("create", { step: "rules" });
eq(yesShare(create), 0.51, "default yes share");
eq(yesShare({ ...create, yesSharePercent: "67.0" }), 0.67, "whole share");
// The chain keeps whole percents: 66.5 would be reviewed as 66.5 and created as 67.
eq(yesShare({ ...create, yesSharePercent: "66.5" }), null, "fractional share");
eq(yesShare({ ...create, yesSharePercent: "0.4" }), null, "share below one percent");
eq(yesShare({ ...create, yesSharePercent: "150" }), null, "over 100");
eq(earlyValue(create), "1", "blank early quorum uses quorum");
eq(earlyValue({ ...create, quorum: "5", earlyQuorum: "3" }), null, "early below quorum");
eq(earlyValue({ ...create, quorum: "5", earlyQuorum: "7" }), "7", "early above quorum");
eq(canContinue(create), true, "default rules");

console.log("dao-governance tests passed");
