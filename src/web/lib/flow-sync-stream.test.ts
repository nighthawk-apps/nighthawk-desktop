import {
  FLOW_ROWS,
  FLOW_COLUMN_MS,
  FLOW_WINDOW,
  FlowStreamSampler,
  PEAK_HOLD,
  flowOmrWeight,
  gridFromHistory,
} from "./flow-sync-stream.ts";

const fail = (msg: string): never => {
  throw new Error(msg);
};

// A download burst fills the network row; work rows start and keep draining after it.
const sampler = new FlowStreamSampler();
sampler.ingest(0, false, "", 0);
const burst = sampler.ingest(10, false, "trial", 1000);
if (!(burst.rows.network.level > 0.9)) fail(`network row should spike: ${burst.rows.network.level}`);
if (!(burst.rows.decrypt.level > 0)) fail("decrypt row empty on a burst");
if (!(burst.rows.tree.level > 0)) fail("tree row empty on a burst");
if (burst.rows.omr.level !== 0) fail("trial sync painted UnifOMR work");
if (burst.flight !== null) fail("no startup scan without startupFlight");

// Inside the hold the wave keeps flowing at the measured rate.
const held = sampler.ingest(10, false, "trial", 2000);
if (!(held.rows.network.level > 0.9)) fail(`network should hold during the hold: ${held.rows.network.level}`);

const after = sampler.ingest(10, false, "trial", 3000);
if (!(after.rows.network.level < 0.05)) fail(`network should fall quiet: ${after.rows.network.level}`);
if (!(after.rows.network.peak > 0.9)) fail("the network peak should stay tinted after the burst");
if (!(after.rows.tree.level > 0)) fail("hashing should keep draining after the download");

// Peaks are held for a few samples, then released.
for (let t = 4000; t <= 7000; t += 1000) sampler.ingest(10, false, "trial", t);
const settled = sampler.ingest(10, false, "trial", 8000);
if (settled.rows.network.peak !== 0) fail(`peak should release after the hold: ${settled.rows.network.peak}`);

// UnifOMR sync lights the omr row.
const omr = new FlowStreamSampler();
omr.ingest(0, true, "UnifOMR 2/2", 0);
const omrGrid = omr.ingest(4, true, "UnifOMR 2/2 digest", 1000);
if (!(omrGrid.rows.omr.level > 0)) fail("UnifOMR row should light during OMR sync");
if (flowOmrWeight(false, "UnifOMR") !== 0) fail("trial mode must not claim UnifOMR weight");

// Startup scan: tinted, stepping, never work; first real progress ends it.
const flight = new FlowStreamSampler();
const first = flight.ingest(500, false, "", 0, true);
if (first.flight === null) fail("startup scan should show from the first frame");
for (const row of FLOW_ROWS) {
  if (first.rows[row].level !== 0) fail(`startup scan painted ${row} work`);
}
const positions = [1, 2, 3, 4].map((n) => flight.ingest(500, false, "", n * 1000, true).flight);
if (new Set(positions).size < 2) fail(`startup scan should step: ${positions.join(",")}`);
const moved = flight.ingest(510, false, "", 5000, true);
if (flight.inStartupFlight || moved.flight !== null) fail("real progress should end the scan");
if (!(moved.rows.network.level > 0.9)) fail("real progress should drive the network row");
flight.reset();
if (!flight.inStartupFlight) fail("reset should re-arm the startup scan");

// Pre-snapshot grid (height 0) handing off to the first real snapshot keeps the scan.
const handoff = new FlowStreamSampler();
handoff.ingest(0, false, "", 0, true);
handoff.ingest(0, false, "", 1000, true);
handoff.rebase(1_500_000, 1500);
const handed = handoff.ingest(1_500_000, false, "", 2000, true);
if (!handoff.inStartupFlight || handed.flight === null) fail("rebase height must not count as progress");
handoff.ingest(1_500_010, false, "", 3000, true);
if (handoff.inStartupFlight) fail("real movement after the hand-off should end the scan");

// Idle without the scan stays empty; an all-zero history normalizes to zero.
const idle = new FlowStreamSampler();
idle.ingest(0, false, "", 0);
const idleGrid = idle.ingest(0, false, "", 1000);
for (const row of FLOW_ROWS) {
  if (idleGrid.rows[row].level !== 0 || idleGrid.rows[row].peak !== 0) fail(`idle ${row} not empty`);
}
const zero = gridFromHistory([{ network: 0, decrypt: 0, tree: 0, omr: 0 }], null);
if (zero.rows.network.level !== 0) fail("zero history should stay empty");

// Timeline columns: each half scaled to its own window peak; header rates average PEAK_HOLD seconds.
const timeline = new FlowStreamSampler();
timeline.ingest(0, false, "", 0);
timeline.ingest(10, false, "trial", 1000);
timeline.ingest(15, false, "trial", 2000);
const cols = timeline.columns();
if (cols.length !== FLOW_WINDOW) fail(`expected ${FLOW_WINDOW} columns, got ${cols.length}`);
if (Math.abs(cols[FLOW_WINDOW - 2][0] - 1) > 1e-3) fail("burst should be the network peak");
if (Math.abs(cols[FLOW_WINDOW - 1][0] - 0.5) > 1e-3) fail("half the burst should be half height");
if (!cols.every(([n, w]) => n >= 0 && n <= 1 && w >= 0 && w <= 1)) fail("columns outside 0..1");
const rate = timeline.recentRates().network;
if (Math.abs(rate - (15 * 768) / PEAK_HOLD) > 1) fail(`header rate should average: ${rate}`);

// Flows every column during the hold, drains, then pauses; the next rate spans the quiet time.
const flowing = new FlowStreamSampler();
flowing.ingest(0, false, "", 0);
flowing.ingest(4, false, "", 1000);
let now = 1000;
for (let i = 0; i < 5; i++) {
  now += FLOW_COLUMN_MS;
  const before = flowing.advances;
  flowing.ingest(4, false, "", now);
  if (flowing.advances !== before + 1) fail("every column in the hold should flow");
}
if (Math.abs(flowing.recentRates().network - 4 * 768) > 1) fail("hold should carry the measured rate");
for (;;) {
  now += FLOW_COLUMN_MS;
  const before = flowing.advances;
  flowing.ingest(4, false, "", now);
  if (flowing.advances === before) break;
}
const paused = flowing.advances;
for (let i = 0; i < 10; i++) {
  now += FLOW_COLUMN_MS;
  flowing.ingest(4, false, "", now);
}
if (flowing.advances !== paused) fail("idle samples should add no columns");
now += FLOW_COLUMN_MS;
flowing.ingest(8, false, "", now);
if (flowing.advances !== paused + 1) fail("activity should resume the flow");
const expectedRate = (4 * 768) / ((now - 1000) / 1000) / PEAK_HOLD;
if (Math.abs(flowing.recentRates().network - expectedRate) > 1) fail("rate should span the quiet stretch");

console.log("flow-sync-stream.test.ts ok");
