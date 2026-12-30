import {
  formatLightSyncBanner,
  formatLightSyncMethod,
  isLightSyncLive,
  isOmrHalted,
  isOmrOverflow,
} from "./sync-label.ts";
import type { LightSyncState } from "./api.ts";

function makeSnap(overrides: Partial<LightSyncState> = {}): LightSyncState {
  return {
    status: "Synced",
    syncType: "TrialDecrypt",
    statusMessage: "Up to date",
    syncTypeMessage: "",
    scannedHeight: 100,
    chainTip: 100,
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

for (const liveStatus of ["Synced", "Syncing", "Scanning"]) {
  if (!isLightSyncLive(makeSnap({ status: liveStatus }))) {
    throw new Error(`expected ${liveStatus} to be live`);
  }
}

for (const nonLive of ["Connecting", "Degraded", "Error", "Idle", "Disconnected"]) {
  if (isLightSyncLive(makeSnap({ status: nonLive }))) {
    throw new Error(`expected ${nonLive} to NOT be live`);
  }
}

if (formatLightSyncMethod(makeSnap({ syncMethod: "UnifOMR", status: "Synced" })) !== "UnifOMR v4") {
  throw new Error("live UnifOMR v4 label mismatch");
}

if (
  formatLightSyncMethod(makeSnap({ syncMethod: "TrialDecrypt", status: "Synced" })) !==
  "Trial decrypt"
) {
  throw new Error("live Trial decrypt label mismatch");
}

if (
  formatLightSyncMethod(makeSnap({ syncMethod: "UnifOMR", status: "Connecting" })) !==
  "UnifOMR v4 · connecting"
) {
  throw new Error("connecting label mismatch");
}

if (
  formatLightSyncMethod(makeSnap({ syncMethod: "TrialDecrypt", status: "Degraded" })) ===
  "Trial decrypt · fallback"
) {
  throw new Error("Degraded must not render legacy fallback label");
}

if (
  formatLightSyncMethod(makeSnap({ syncMethod: "TrialDecrypt", status: "Error" })) !==
  "Trial decrypt · not connected"
) {
  throw new Error("not-connected label mismatch");
}

for (const reason of ["OmrWindowOverflow", "ServerOmrUnsupported", "OmrDetectionFailed"]) {
  const halted = makeSnap({
    syncMethod: "UnifOMR",
    status: "Error",
    fallbackReason: reason,
    omrOverflowHeight: reason === "OmrWindowOverflow" ? 0 : null,
  });
  if (!isOmrHalted(halted)) {
    throw new Error(`expected ${reason} to be halted`);
  }
  if (isOmrOverflow(halted) !== (reason === "OmrWindowOverflow")) {
    throw new Error(`isOmrOverflow mismatch for ${reason}`);
  }
  if (formatLightSyncMethod(halted) !== "UnifOMR v4 paused — trial decryption required") {
    throw new Error(`halted label mismatch for ${reason}: ${formatLightSyncMethod(halted)}`);
  }
}
if (isOmrHalted(makeSnap({ status: "Error", fallbackReason: "None" }))) {
  throw new Error("Error with None fallbackReason must not be isOmrHalted");
}

const banner = formatLightSyncBanner(
  makeSnap({
    syncMethod: "UnifOMR",
    status: "Syncing",
    scannedHeight: 42,
    chainTip: 100,
    statusMessage: "Scanning blocks",
  }),
);
if (banner !== "UnifOMR v4 · 42/100 · Scanning blocks") {
  throw new Error(`unexpected banner: ${banner}`);
}

console.log("sync-label.test.ts ok");
