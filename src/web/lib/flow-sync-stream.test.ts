import { FlowStreamSampler, flowOmrWeight } from "./flow-sync-stream.ts";

const sampler = new FlowStreamSampler();
sampler.ingest(0, false, "", 0);
const burst = sampler.ingest(10, false, "trial", 1000);
const last = burst[burst.length - 1];
if (!(last.download > 0.9)) throw new Error(`download spike missing: ${last.download}`);
if (!(last.pedersen > 0)) throw new Error("pedersen half was empty on a download burst");
if (last.unifomr !== 0) throw new Error("trial sync painted an UnifOMR share");

const trailing = sampler.ingest(10, false, "trial", 2000);
const trailed = trailing[trailing.length - 1];
if (!(trailed.download < 0.05)) throw new Error(`download should fall quiet, got ${trailed.download}`);
if (!(trailed.pedersen > 0)) throw new Error("pedersen decrypt should keep draining after the download spike");

const omr = new FlowStreamSampler();
omr.ingest(0, true, "UnifOMR 2/2", 0);
const mixed = omr.ingest(4, true, "UnifOMR 2/2 digest", 1000);
const omrLast = mixed[mixed.length - 1];
if (!(omrLast.unifomr > omrLast.pedersen)) {
  throw new Error(`UnifOMR should take the larger lower share, got ${omrLast.unifomr} vs ${omrLast.pedersen}`);
}
if (flowOmrWeight(false, "UnifOMR") !== 0) throw new Error("trial mode must not claim UnifOMR weight");

// Startup flight: light, stepping fill before any height movement; never fakes work.
const flight = new FlowStreamSampler();
const first = flight.ingest(500, false, "", 0, true);
const firstLast = first[first.length - 1];
if (!(firstLast.download > 0 && firstLast.download <= 0.5)) {
  throw new Error(`startup flight should be a light fill from the first frame, got ${firstLast.download}`);
}
if (firstLast.pedersen + firstLast.unifomr !== 0) throw new Error("startup flight must not paint decrypt work");
const levels = [1, 2, 3, 4].map((n) => {
  const cols = flight.ingest(500, false, "", n * 1000, true);
  return cols[cols.length - 1].download;
});
if (new Set(levels).size < 2) throw new Error(`startup flight should step, got ${levels.join(",")}`);
if (!flight.inStartupFlight) throw new Error("no height movement yet, should still be in startup flight");
const moved = flight.ingest(510, false, "", 5000, true);
if (flight.inStartupFlight) throw new Error("first real progress should end startup flight");
if (!(moved[moved.length - 1].download > 0.9)) throw new Error("real progress should drive the fill");
const stalled = flight.ingest(510, false, "", 6000, true);
if (!(stalled[stalled.length - 1].download < 0.05)) {
  throw new Error("after real progress, a stall shows the real (quiet) rate, not flight");
}
flight.reset();
if (!flight.inStartupFlight) throw new Error("reset should re-arm startup flight");

// Pre-snapshot strip (height 0) handing off to the first real snapshot: rebase keeps flight.
const handoff = new FlowStreamSampler();
handoff.ingest(0, false, "", 0, true);
handoff.ingest(0, false, "", 1000, true);
handoff.rebase(1_500_000, 1500);
const handed = handoff.ingest(1_500_000, false, "", 2000, true);
if (!handoff.inStartupFlight) throw new Error("first snapshot height must not count as progress after rebase");
if (!(handed[handed.length - 1].download > 0 && handed[handed.length - 1].download <= 0.5)) {
  throw new Error("flight should keep stepping across the hand-off");
}
handoff.ingest(1_500_010, false, "", 3000, true);
if (handoff.inStartupFlight) throw new Error("real movement after the hand-off should end flight");

const idle = new FlowStreamSampler();
idle.ingest(0, false, "", 0);
const idleCols = idle.ingest(0, false, "", 1000);
if (idleCols[idleCols.length - 1].download !== 0) throw new Error("without startup flight an idle strip stays empty");

console.log("flow-sync-stream.test.ts ok");
