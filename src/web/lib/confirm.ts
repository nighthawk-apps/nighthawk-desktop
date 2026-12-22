import { t } from "../i18n/index.ts";

export interface ConfirmRequest {
  message: string;
  /** Text of the button that goes ahead: the same words as the button that opened the dialog. */
  action: string;
  /** Red button, for something that cannot be undone. */
  danger?: boolean;
}

/**
 * Ask before an action. True only when the person presses the action button.
 *
 * Do not use `window.confirm`: the macOS web view has no JavaScript dialogs, so
 * there it answers "no" at once without showing anything.
 */
export function askConfirm({ message, action, danger = false }: ConfirmRequest): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.className = "nh-confirm";
  const text = document.createElement("p");
  text.id = "nh-confirm-text";
  text.textContent = message;
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-labelledby", text.id);
  const cancel = document.createElement("button");
  cancel.className = "cancel";
  cancel.textContent = t("common.cancel");
  const go = document.createElement("button");
  go.className = danger ? "go danger" : "go";
  go.textContent = action;
  const buttons = document.createElement("div");
  buttons.append(cancel, go);
  dialog.append(text, buttons);

  return new Promise((resolve) => {
    // Escape closes the dialog too, and leaves the empty return value.
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "yes");
    });
    // The key that closes the dialog must not also close what is behind it.
    dialog.addEventListener("keydown", (e) => e.stopPropagation());
    cancel.addEventListener("click", () => dialog.close(""));
    go.addEventListener("click", () => dialog.close("yes"));
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}
