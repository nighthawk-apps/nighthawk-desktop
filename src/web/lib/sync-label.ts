import type { LightSyncState } from "./api";
import { t } from "../i18n/index.ts";

export function isLightSyncLive(snap: LightSyncState): boolean {
  return ["Synced", "Syncing", "Scanning"].includes(snap.status);
}

export function formatLightSyncMethod(snap: LightSyncState): string {
  const m = snap.syncMethod || snap.syncType || "Unknown";
  const base = /unifomr|omr/i.test(m)
    ? "UnifOMR"
    : /trial/i.test(m)
      ? t("sync.method_trial")
      : m;
  if (snap.status === "Connecting") return `${base} · ${t("sync.connecting")}`;
  if (snap.status === "Degraded") return `${base} · ${t("sync.fallback")}`;
  if (!isLightSyncLive(snap)) return `${base} · ${t("sync.not_connected")}`;
  return base;
}

export function formatLightSyncBanner(snap: LightSyncState): string {
  return `${formatLightSyncMethod(snap)} · ${snap.scannedHeight}/${snap.chainTip} · ${snap.statusMessage}`;
}

