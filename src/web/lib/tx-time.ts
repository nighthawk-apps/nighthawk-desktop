/** Date and time of a transaction for the history, or "" when the block time is not known. */
export function formatTxTime(unixSeconds: number, locale: string): string {
  if (!(unixSeconds > 0)) return "";
  const date = new Date(unixSeconds * 1000);
  const style: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  };
  try {
    return new Intl.DateTimeFormat(locale, style).format(date);
  } catch {
    // A WebView without data for this language still shows the date.
    return new Intl.DateTimeFormat(undefined, style).format(date);
  }
}
