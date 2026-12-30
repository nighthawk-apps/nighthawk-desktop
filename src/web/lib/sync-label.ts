import type { LightSyncState } from "./api";
import { t } from "../i18n/index.ts";

export function isLightSyncLive(snap: LightSyncState): boolean {
  return ["Synced", "Syncing", "Scanning"].includes(snap.status);
}

export function isOmrHalted(snap: LightSyncState): boolean {
  return snap.status === "Error" && snap.fallbackReason !== "" && snap.fallbackReason !== "None";
}

export function isOmrOverflow(snap: LightSyncState): boolean {
  return snap.fallbackReason === "OmrWindowOverflow";
}

export function formatLightSyncMethod(snap: LightSyncState): string {
  if (isOmrHalted(snap)) return t("wallet.omr_paused");
  const m = snap.syncMethod || snap.syncType || "Unknown";
  const base = /unifomr|omr/i.test(m)
    ? "UnifOMR v4"
    : /trial/i.test(m)
      ? t("sync.method_trial")
      : m;
  if (snap.status === "Connecting") return `${base} · ${t("sync.connecting")}`;
  if (!isLightSyncLive(snap)) return `${base} · ${t("sync.not_connected")}`;
  return base;
}

export function formatLightSyncBanner(snap: LightSyncState): string {
  return `${formatLightSyncMethod(snap)} · ${snap.scannedHeight}/${snap.chainTip} · ${snap.statusMessage}`;
}

