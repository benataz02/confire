import { createElement as h } from "react";
import { getI18nBundle } from "@ui5/webcomponents-base/dist/i18nBundle.js";
import { Bar, Button, Label, Modals, MessageBoxAction, Text, TextArea } from "@ui5/webcomponents-react";

// Promise-returning confirm built on Modals.showMessageBox — no host component or context needed,
// but <Modals /> must be rendered once in the tree (see main.tsx). Resolves true when the user
// picks the confirm action, false on Cancel/Escape. A caller-supplied actionText stays as given;
// the default "OK" is translated here. MessageBoxAction.Cancel is UI5's own action, so UI5
// localises Cancel.
export async function confirm({
  title,
  message,
  actionText,
  destructive = false,
}: {
  title?: string;
  message: string;
  /** label of the confirming button, e.g. "Delete". Omit for the translated OK. */
  actionText?: string;
  /** show the warning highlight (destructive/irreversible actions) */
  destructive?: boolean;
}): Promise<boolean> {
  const label = actionText ?? (await getI18nBundle("@confire/ui")).getText("UI_OK");
  return new Promise((resolve) => {
    Modals.showMessageBox({
      type: destructive ? "Warning" : "Confirm",
      titleText: title,
      children: message,
      actions: [label, MessageBoxAction.Cancel],
      emphasizedAction: label,
      onClose: (action) => resolve(action === label),
    });
  });
}

/** An error message box offering Retry: resolves true when the user picks it, false on Close/Escape.
 *  Both are UI5's own actions, so UI5 localises them. */
export function retryError({ title, message }: { title?: string; message: string }): Promise<boolean> {
  return new Promise((resolve) => {
    Modals.showMessageBox({
      type: "Error",
      titleText: title,
      children: message,
      actions: [MessageBoxAction.Retry, MessageBoxAction.Close],
      emphasizedAction: MessageBoxAction.Retry,
      onClose: (action) => resolve(action === MessageBoxAction.Retry),
    });
  });
}

/** An error message box with Close only (UI5's own action, so UI5 localises it). Resolves on close. */
export function errorBox({ title, message }: { title?: string; message: string }): Promise<void> {
  return new Promise((resolve) => {
    Modals.showMessageBox({
      type: "Error",
      titleText: title,
      children: message,
      actions: [MessageBoxAction.Close],
      onClose: () => resolve(),
    });
  });
}

// The browser's own text for a fetch that never got an answer: Chrome, Firefox, Safari.
// shortcut: matched by message, as fetch gives no code; extend if another engine words it differently.
const NETWORK = /^(Failed to fetch|NetworkError when attempting to fetch resource\.|Load failed)$/;

/** A failure that means a connection is down, as the title and sentence a user reads; null for any
 *  other. SERVICE_UNAVAILABLE is SAP out of reach (b1.ts: no agent paired, or it can't be reached),
 *  its message already the server's own sentence; a fetch TypeError is Confire itself out of reach. */
export function connectionError(err: unknown, getText: (key: string) => string): { title: string; message: string } | null {
  if (err instanceof TypeError && NETWORK.test(err.message))
    return { title: getText("UI_NO_CONNECTION_TITLE"), message: getText("UI_NO_CONNECTION") };
  if (err instanceof Error && (err as { code?: unknown }).code === "SERVICE_UNAVAILABLE")
    return { title: getText("UI_SAP_UNAVAILABLE_TITLE"), message: err.message };
  return null;
}

let connectionBoxOpen = false;
/** connectionError() as an error box: one at a time, as every query on the page fails together.
 *  For the QueryCache's onError (main.tsx); other failures are left to the page. */
export async function connectionErrorBox(err: unknown): Promise<void> {
  if (connectionBoxOpen) return;
  const bundle = await getI18nBundle("@confire/ui");
  const box = connectionError(err, (k) => bundle.getText(k));
  if (!box || connectionBoxOpen) return;
  connectionBoxOpen = true;
  await errorBox(box);
  connectionBoxOpen = false;
}

/** confirm() with a note: the reason a decision carries onto the project timeline ("Send back",
 *  "Decline"). Resolves the trimmed note ("" when left empty), or null on Cancel/Escape. Same host
 *  as confirm — a .ts module, so the dialog is built with createElement rather than JSX. */
export async function promptNote({ title, message, actionText, label }: {
  title: string;
  message: string;
  actionText: string;
  /** omit for the translated "Note (optional)" */
  label?: string;
}): Promise<string | null> {
  const i18n = await getI18nBundle("@confire/ui");
  const noteLabel = label ?? i18n.getText("UI_NOTE_OPTIONAL");
  const cancel = i18n.getText("UI_CANCEL");
  return new Promise((resolve) => {
    let note = "";
    let done = false;
    const finish = (v: string | null) => { if (!done) { done = true; resolve(v); } };
    const id = `note-${Math.random().toString(36).slice(2)}`;
    const dialog = Modals.showDialog({
      headerText: title,
      style: { width: "min(32rem, 90vw)" },
      onClose: () => finish(null),
      children: h("div", { style: { display: "flex", flexDirection: "column", gap: "0.5rem" } },
        h(Text, null, message),
        h(Label, { for: id, style: { marginTop: "0.5rem" } }, noteLabel),
        h(TextArea, {
          id, rows: 4, maxlength: 2000, growing: true, style: { width: "100%" },
          onInput: (e: { target: { value?: string } }) => { note = e.target.value ?? ""; },
        })),
      footer: h(Bar, {
        design: "Footer",
        endContent: [
          h(Button, { key: "ok", design: "Emphasized", onClick: () => { finish(note.trim()); dialog.close(); } }, actionText),
          h(Button, { key: "cancel", design: "Transparent", onClick: () => { finish(null); dialog.close(); } }, cancel),
        ],
      }),
    });
  });
}
