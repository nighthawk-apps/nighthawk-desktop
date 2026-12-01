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

console.log("flow-sync-stream.test.ts ok");
