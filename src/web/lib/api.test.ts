import {
  formatInvokeError,
  hasNewBlock,
  isNoticeTxHash,
  prefsFeeTier,
  spendReady,
  type LightSyncState,
  type Prefs,
} from "./api.ts";

// formatInvokeError tests
if (formatInvokeError("plain error") !== "plain error") {
  throw new Error("string error failed");
}
if (formatInvokeError(new Error("boom")) !== "boom") {
  throw new Error("Error instance failed");
}
if (formatInvokeError({ message: "rpc failed" }) !== "rpc failed") {
  throw new Error("object.message failed");
}
if (formatInvokeError({ error: "vault locked" }) !== "vault locked") {
  throw new Error("object.error failed");
}
const jsonObj = formatInvokeError({ code: 42 });
if (jsonObj.includes("[object Object]") || !jsonObj.includes("42")) {
  throw new Error(`object serialization failed: ${jsonObj}`);
}

const redacted = formatInvokeError(
  "failed to reach https://secret.example.com:9067 or tcp+tls://10.0.0.1:443 from 192.168.1.55:18347",
);
if (
  redacted.includes("secret.example.com") ||
  redacted.includes("10.0.0.1") ||
  redacted.includes("192.168.1.55") ||
  !redacted.includes("[redacted-url]") ||
  !redacted.includes("[redacted-addr]")
) {
  throw new Error(`redaction failed: ${redacted}`);
}

// spendReady tests
function snap(overrides: Partial<LightSyncState> = {}): LightSyncState {
  return {
    status: "Synced",
    syncType: "TrialDecrypt",
    statusMessage: "Synced",
    syncTypeMessage: "",
    scannedHeight: 500,
    chainTip: 500,
    omrAvailable: false,
    syncMethod: "TrialDecrypt",
    fallbackReason: "None",
    fallbackUserMessage: "",
    omrOverflowHeight: null,
    clueKeyStatus: "Unknown",
    protoVersionMismatch: false,
    ...overrides,
  };
}

if (spendReady(null)) throw new Error("null snap must not be spendReady");
if (spendReady(snap({ protoVersionMismatch: true }))) {
  throw new Error("protoVersionMismatch must block spendReady");
}
if (spendReady(snap({ chainTip: 0, scannedHeight: 0 }))) {
  throw new Error("zero tip must block spendReady");
}
if (spendReady(snap({ scannedHeight: 499, chainTip: 500 }))) {
  throw new Error("cursor behind tip must block spendReady");
}
if (spendReady(snap({ status: "Syncing" }))) {
  throw new Error("Syncing status must block spendReady");
}
if (!spendReady(snap({ status: "Synced", scannedHeight: 500, chainTip: 500 }))) {
  throw new Error("Synced at tip must be spendReady");
}
if (spendReady(snap({ status: "Degraded", scannedHeight: 500, chainTip: 500 }))) {
  throw new Error("Degraded must not be spendReady");
}
if (spendReady(snap({ status: "Error", scannedHeight: 500, chainTip: 500 }))) {
  throw new Error("Error must not be spendReady");
}

if (!isNoticeTxHash("notice:" + "a".repeat(64))) {
  throw new Error("notice: prefix must be recognized by isNoticeTxHash");
}
if (isNoticeTxHash("a".repeat(64))) {
  throw new Error("ordinary tx hash must not match isNoticeTxHash");
}

// prefsFeeTier tests
const basePrefs = { feeTier: "normal" } as Prefs;
if (prefsFeeTier({ ...basePrefs, feeTier: "economy" }) !== "economy") {
  throw new Error("economy tier not preserved");
}
if (prefsFeeTier({ ...basePrefs, feeTier: "priority" }) !== "priority") {
  throw new Error("priority tier not preserved");
}
if (prefsFeeTier({ ...basePrefs, feeTier: "bogus" as unknown as "normal" }) !== "normal") {
  throw new Error("unknown feeTier must fall back to normal");
}

// A received token changes no DRK balance, so the new block has to reload the lists.
const at = (scannedHeight: number, chainTip: number) => ({ scannedHeight, chainTip }) as LightSyncState;
if (!hasNewBlock(at(86, 86), 85)) throw new Error("a new block must reload the lists");
if (hasNewBlock(at(86, 86), 86)) throw new Error("the same block must not reload again");
if (hasNewBlock(at(50, 86), 49)) throw new Error("no reload while the wallet catches up");
if (hasNewBlock(at(0, 0), -1)) throw new Error("no reload before the tip is known");

console.log("api.test.ts ok");
