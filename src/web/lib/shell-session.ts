/** Desktop shell placement. UI only: no wallet, network, or sync behavior. */

export const SHELL_STORAGE_KEY = "nighthawk-shell";

/** Wallet first, then the rest of the rail. Chat stays on the rail. */
export const RAIL_TABS = ["wallet", "chat", "dex", "dao", "mine", "settings"] as const;
export type AppTab = (typeof RAIL_TABS)[number];

/** Horizontal wallet tabs. Send / Receive / Request stay inside the wallet. */
export const WALLET_SECTIONS = [
  "summary",
  "send",
  "receive",
  "request",
  "transactions",
  "tokens",
  "more",
] as const;
export type WalletSection = (typeof WALLET_SECTIONS)[number];

export interface ShellState {
  tab: AppTab;
  section: WalletSection;
  /** Hide balances in the wallet header. Not written into the URL. */
  discreet: boolean;
}

export const DEFAULT_SHELL: ShellState = {
  tab: "wallet",
  section: "summary",
  discreet: false,
};

export function isAppTab(value: string): value is AppTab {
  return (RAIL_TABS as readonly string[]).includes(value);
}

export function isWalletSection(value: string): value is WalletSection {
  return (WALLET_SECTIONS as readonly string[]).includes(value);
}

export function isTransferSection(
  section: WalletSection,
): section is "send" | "receive" | "request" {
  return section === "send" || section === "receive" || section === "request";
}

/** `#wallet/send` or `#chat`. Unknown paths return null so stored state can win. */
export function parseShellHash(hash: string): { tab: AppTab; section?: WalletSection } | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  const parts = raw.split("/");
  if (parts.length > 2) return null;
  const [tabPart, sectionPart] = parts;
  if (!tabPart || !isAppTab(tabPart)) return null;
  if (sectionPart === undefined) return { tab: tabPart };
  if (tabPart !== "wallet" || !isWalletSection(sectionPart)) return null;
  return { tab: "wallet", section: sectionPart };
}

export function formatShellHash(state: ShellState): string {
  if (state.tab === "wallet") return `#wallet/${state.section}`;
  return `#${state.tab}`;
}

export function parseStoredShell(raw: string | null): ShellState | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (!data || typeof data !== "object") return null;
    if (typeof data.tab !== "string" || !isAppTab(data.tab)) return null;
    if (typeof data.section !== "string" || !isWalletSection(data.section)) return null;
    if (typeof data.discreet !== "boolean") return null;
    return { tab: data.tab, section: data.section, discreet: data.discreet };
  } catch {
    return null;
  }
}

export function serializeShell(state: ShellState): string {
  return JSON.stringify({
    v: 1,
    tab: state.tab,
    section: state.section,
    discreet: state.discreet,
  });
}

/**
 * A deep link picks the tab and, for wallet, the section.
 * Discreet mode always comes from storage so the URL does not advertise it.
 * An empty or invalid hash keeps the stored shell, or the wallet summary default.
 */
export function resolveShell(hash: string, storedRaw: string | null): ShellState {
  const stored = parseStoredShell(storedRaw) ?? DEFAULT_SHELL;
  const fromHash = parseShellHash(hash);
  if (!fromHash) return stored;
  return {
    tab: fromHash.tab,
    section: fromHash.section ?? stored.section,
    discreet: stored.discreet,
  };
}

type Listener = () => void;

export interface ShellEventTarget {
  addEventListener(type: string, fn: Listener): void;
  removeEventListener(type: string, fn: Listener): void;
}

export interface ShellLifecycleHost {
  window: ShellEventTarget;
  document: ShellEventTarget & { visibilityState: string };
}

/**
 * Flush on background (hidden or pagehide) and re-read on foreground (pageshow)
 * or when the hash changes. Works in the Tauri webview on macOS, Windows, and Linux.
 */
export function bindShellLifecycle(
  handlers: {
    onFlush: () => void;
    onResume: () => void;
    onHash: () => void;
  },
  host?: ShellLifecycleHost,
): () => void {
  const resolved = host ?? defaultHost();
  if (!resolved) return () => {};
  const onVis = () => {
    if (resolved.document.visibilityState === "hidden") handlers.onFlush();
  };
  const onPageHide = () => handlers.onFlush();
  const onPageShow = () => handlers.onResume();
  const onHash = () => handlers.onHash();
  resolved.document.addEventListener("visibilitychange", onVis);
  resolved.window.addEventListener("pagehide", onPageHide);
  resolved.window.addEventListener("pageshow", onPageShow);
  resolved.window.addEventListener("hashchange", onHash);
  return () => {
    resolved.document.removeEventListener("visibilitychange", onVis);
    resolved.window.removeEventListener("pagehide", onPageHide);
    resolved.window.removeEventListener("pageshow", onPageShow);
    resolved.window.removeEventListener("hashchange", onHash);
  };
}

function defaultHost(): ShellLifecycleHost | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  return { window, document };
}
