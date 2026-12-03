import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, FlexBox, MessageStrip, Text, Title } from "@ui5/webcomponents-react";
import { formatLocale } from "@confire/ui/format/format.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useI18n } from "../../i18n.ts";
import { meQuery, orpc } from "../../orpc.ts";

export type Addon = "configurator" | "portal" | "crm";
export const addonName = (addon: Addon) => ({ configurator: "NAV_CONFIGURATOR", portal: "NAV_PORTAL", crm: "NAV_CRM" })[addon];
// shortcut: no product shot of the CRM yet (the site sells none); add public/addons/crm.webp and drop this.
const SHOT: Record<Addon, boolean> = { configurator: true, portal: true, crm: false };

// The page an admin of a workspace without an add-on reaches from its locked entry (licensing spec §5.4):
// what it does, a screenshot (the site's product shot), and Ask for a demo — once asked, the date instead.
export function AddonPage({ addon }: { addon: Addon }) {
  const i18n = useI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const qc = useQueryClient();
  const demoAt = useQuery(meQuery).data?.license[`${addon}DemoAt`];
  const ask = useMutation(orpc.license.requestDemo.mutationOptions({
    // The stamp is me's; written in place rather than refetching the whole identity.
    onSuccess: (r) => qc.setQueryData(meQuery.queryKey, (m) => m && { ...m, license: { ...m.license, [`${addon}DemoAt`]: r.demoAt } }),
    onError: (e) => toast(e.message),
  }));
  const name = t(addonName(addon));
  const key = addon.toUpperCase();

  return (
    <FlexBox direction="Column" style={{ height: "100%", overflow: "auto", boxSizing: "border-box", padding: "1.5rem 2rem", gap: "0.75rem" }}>
      <Title level="H2">{name}</Title>
      {[1, 2, 3].map((n) => <Text key={n}>{t(`ADDON_${key}_${n}`)}</Text>)}
      <div>
        {demoAt ? (
          <MessageStrip design="Positive" hideCloseButton>{t("ADDON_DEMO_REQUESTED", new Date(demoAt).toLocaleDateString(formatLocale()))}</MessageStrip>
        ) : (
          <Button design="Emphasized" disabled={ask.isPending} onClick={() => ask.mutate({ addon })}>{t("ADDON_ASK_DEMO")}</Button>
        )}
      </div>
      {SHOT[addon] ? <img src={`/addons/${addon}.webp`} alt={name}
        style={{ maxWidth: "60rem", width: "100%", border: "1px solid var(--sapGroup_TitleBorderColor)", borderRadius: "var(--sapElement_BorderCornerRadius)" }} /> : null}
    </FlexBox>
  );
}
