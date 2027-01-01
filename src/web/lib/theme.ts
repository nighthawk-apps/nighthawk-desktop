export type NighthawkTheme = "stealth" | "light" | "paper" | "midnight" | "cyberpunk" | "pro";

const STORAGE_KEY = "nighthawk-theme";

/** Legacy stored names that still mean the canonical dark theme, Stealth. */
const THEME_ALIASES: Record<string, NighthawkTheme> = {
  dark: "stealth",
};

export function normalizeTheme(stored: string | null): NighthawkTheme {
  if (
    stored === "stealth" ||
    stored === "light" ||
    stored === "paper" ||
    stored === "midnight" ||
    stored === "cyberpunk" ||
    stored === "pro"
  ) {
    return stored;
  }
  const alias = stored?.trim().toLowerCase();
  if (alias && alias in THEME_ALIASES) {
    return THEME_ALIASES[alias];
  }
  // No saved choice: Cyberpunk for a light or a dark system theme.
  return "cyberpunk";
}

export function currentTheme(): NighthawkTheme {
  const stored = localStorage.getItem(STORAGE_KEY);
  const theme = normalizeTheme(stored);
  // Rewrite a legacy alias so the next launch keeps the user's dark-theme choice.
  if (stored !== null && stored !== theme) {
    localStorage.setItem(STORAGE_KEY, theme);
  }
  return theme;
}

export function applyTheme(theme: NighthawkTheme) {
  if (theme === "stealth") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = theme;
  }
  localStorage.setItem(STORAGE_KEY, theme);
}

if (typeof localStorage !== "undefined") {
  applyTheme(currentTheme());
}
