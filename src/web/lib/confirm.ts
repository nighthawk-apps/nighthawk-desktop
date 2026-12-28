import { t } from "../i18n/index.ts";

export interface ConfirmRequest {
  message: string;
  /** Text of the button that goes ahead: the same words as the button that opened the dialog. */
  action: string;
  /** Red button, for something that cannot be undone. */
  danger?: boolean;
}

interface DialogButton {
  label: string;
  className: string;
  /** What the dialog answers when this button closes it. */
  value: string;
}

/**
 * Show a dialog and wait until it is closed. The first button gets the focus.
 *
 * Do not use `window.confirm` or `window.alert`: the macOS web view has no
 * JavaScript dialogs, so there they return at once without showing anything.
 */
let nextConfirmDialogId = 0;

function openDialog(message: string, buttons: DialogButton[]): Promise<string> {
  const dialog = document.createElement("dialog");
  dialog.className = "nh-confirm";
  const text = document.createElement("p");
  text.id = `nh-confirm-text-${++nextConfirmDialogId}`;
  text.textContent = message;
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-labelledby", text.id);
  const row = document.createElement("div");
  for (const { label, className, value } of buttons) {
    const button = document.createElement("button");
    button.className = className;
    button.textContent = label;
    button.addEventListener("click", () => dialog.close(value));
    row.append(button);
  }
  dialog.append(text, row);

  return new Promise((resolve) => {
    // Escape closes the dialog too, and leaves the empty return value.
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue);
    });
    // The key that closes the dialog must not also close what is behind it.
    dialog.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(dialog);
    dialog.showModal();
    row.querySelector("button")?.focus();
  });
}

/** Ask before an action. True only when the person presses the action button. */
export async function askConfirm({ message, action, danger = false }: ConfirmRequest): Promise<boolean> {
  const answer = await openDialog(message, [
    { label: t("common.cancel"), className: "cancel", value: "" },
    { label: action, className: danger ? "go danger" : "go", value: "yes" },
  ]);
  return answer === "yes";
}

/** Tell the person something they must not miss. Resolves once it is closed. */
export async function showNotice(title: string, message: string): Promise<void> {
  await openDialog(`${title}\n\n${message}`, [{ label: t("common.close"), className: "go", value: "" }]);
}
