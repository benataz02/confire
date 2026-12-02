import { Link, MessageStrip } from "@ui5/webcomponents-react";
import { useUiI18n } from "../i18n.ts";
import { hardRedirect, origins } from "../host.ts";

/** Confire's operator is signed in as this user (spec 2026-11-16-admin-panel-design.md §5.2): said
 *  under the ShellBar of both apps while the session is an impersonation (`me.impersonating`). Back to
 *  admin ends it on this origin — the plugin restores the operator's session from its admin_session
 *  cookie — and returns to the panel. */
export function ImpersonationStrip({ name }: { name: string }) {
  const i18n = useUiI18n();
  const back = async () => {
    // To the panel even if this failed (an expired impersonation, say): it shows the state the browser is
    // in — still signed in as the user, with its own Back to admin, or signed out, with sign-in.
    await fetch("/api/auth/admin/stop-impersonating", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
      .catch(() => undefined);
    void hardRedirect(origins().admin);
  };
  return (
    <MessageStrip design="Critical" hideCloseButton>
      {i18n.getText("UI_IMPERSONATING", name)} — <Link onClick={() => void back()}>{i18n.getText("UI_BACK_TO_ADMIN")}</Link>
    </MessageStrip>
  );
}
