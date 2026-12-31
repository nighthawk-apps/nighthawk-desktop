/** Title element id referenced by the chat request dialog's `aria-labelledby`. */
export const CHAT_REQUEST_DIALOG_TITLE_ID = "chat-request-dialog-title";

/** True when this key should dismiss the chat payment-request dialog. */
export function chatRequestDialogDismissesOnKey(key: string): boolean {
  return key === "Escape";
}
