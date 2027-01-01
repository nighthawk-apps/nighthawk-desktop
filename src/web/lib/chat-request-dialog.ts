/** Title element id referenced by the chat request dialog's `aria-labelledby`. */
export const CHAT_REQUEST_DIALOG_TITLE_ID = "chat-request-dialog-title";

/** True when this key should dismiss the chat payment-request dialog. */
export function chatRequestDialogDismissesOnKey(key: string): boolean {
  return key === "Escape";
}

/** Selector for the controls Tab can reach inside the request dialog. */
export const CHAT_REQUEST_DIALOG_FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab (or Shift+Tab) should move inside a dialog with `count` focusable
 * controls when the focused control is at `index` (`-1` when focus is on the
 * dialog itself or outside the controls). Returns `null` when the browser's
 * own Tab order already stays inside the dialog.
 */
export function chatRequestDialogTabTarget(
  count: number,
  index: number,
  shift: boolean,
): number | null {
  if (count <= 0) return -1;
  if (index < 0) return shift ? count - 1 : 0;
  if (shift && index === 0) return count - 1;
  if (!shift && index === count - 1) return 0;
  return null;
}
