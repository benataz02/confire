import { createFileRoute } from "@tanstack/react-router";
import { Title } from "@ui5/webcomponents-react";
import { NotificationSettings } from "@confire/ui/notifications/Notifications.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { notifications } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";

// Every seat's own switches (notifications spec §10), viewers included: each project event on the
// bell and by mail.
export const Route = createFileRoute("/$slug/notifications")({ component: Notifications });

function Notifications() {
  const i18n = useI18n();
  const ui = useUiI18n();
  return (
    <div style={{ padding: "1rem", maxWidth: 840, margin: "0 auto", display: "flex", flexDirection: "column", gap: "1rem" }}>
      <Title level="H3">{ui.getText("UI_NOTIF_TITLE")}</Title>
      <NotificationSettings api={notifications} getText={i18n.getText.bind(i18n)} intro={i18n.getText("NOTIF_PAGE_INTRO")} />
    </div>
  );
}
