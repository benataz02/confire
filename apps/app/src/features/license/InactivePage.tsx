import { useQueryClient } from "@tanstack/react-query";
import { ObjectPage, ObjectPageSection, ObjectPageTitle, Title, Toolbar, ToolbarButton } from "@ui5/webcomponents-react";
import { authUrl, hardRedirect } from "@confire/ui/host.ts";
import { authClient } from "../../auth-client.ts";
import { useI18n } from "../../i18n.ts";
import { useIsAdmin } from "../../orpc.ts";
import { BillingSettings } from "../settings/BillingSettings.tsx";

// A workspace that is not active (licensing spec §5.2) gets this instead of the shell: every staff procedure
// but billing refuses it. Admins keep Settings → Billing (an invoice to pay, details to fix); all can sign out.
export function InactivePage() {
  const i18n = useI18n();
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    void hardRedirect(authUrl("/login"));
  };
  return (
    <ObjectPage hidePinButton style={{ height: "100vh" }}
      titleArea={<ObjectPageTitle header={<Title>{i18n.getText("LICENSE_INACTIVE")}</Title>}
        actionsBar={<Toolbar design="Transparent">
          <ToolbarButton design="Transparent" icon="log" text={i18n.getText("SHELL_AUTH_SIGN_OUT")} onClick={() => void signOut()} />
        </Toolbar>} />}>
      {isAdmin ? <ObjectPageSection id="billing" titleText={i18n.getText("BILLING_TAB")}><BillingSettings /></ObjectPageSection> : undefined}
    </ObjectPage>
  );
}
