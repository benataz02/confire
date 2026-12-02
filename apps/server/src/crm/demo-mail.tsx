import { CONFIRE, H1, Layout, P } from "../platform/mail/layout.tsx";

// The marketing site's demo request (spec 2026-10-30 §9, 2026-11-11 §8), to Confire's own inbox.
// Plain fields on purpose: it is read once, by the owner, and answered with Reply. The qualifying
// answers come first, since they decide the reply.

export type DemoRequest = { name: string; email: string; company: string; erp: string; volume: string; role: string; message: string; lang: "en" | "es" | "eu" };

/** Per field, since `other` means another ERP in one and another role in the other. "" is unanswered. */
const LABELS = {
  erp: { b1: "SAP Business One", "b1-beas": "SAP Business One with Beas", "sap-other": "Another SAP product", other: "Another ERP" },
  volume: { lt10: "Under 10", "10-50": "10–50", "50-200": "50–200", gt200: "Over 200" },
  role: { management: "Owner or management", sales: "Sales", engineering: "Engineering", it: "IT", other: "Other" },
} as const;
const label = (field: keyof typeof LABELS, v: string) => (LABELS[field] as Record<string, string>)[v] ?? "—";

export function DemoRequestMail({ name, email, company, erp, volume, role, message, lang, utm }: DemoRequest & { utm: Record<string, string> }) {
  const rows: [string, string][] = [
    ["ERP", label("erp", erp)], ["Quotations per month", label("volume", volume)], ["Role", label("role", role)],
    ["Name", name], ["Email", email], ["Company", company], ["Language", lang],
  ];
  return (
    <Layout brand={CONFIRE} preview={`${company} asks for a demo`} replyable>
      <H1>Demo request: {company}</H1>
      {rows.map(([k, v]) => <P key={k}><b>{k}:</b> {v}</P>)}
      <P><b>What brought them here:</b></P>
      <P>{message || "—"}</P>
      {Object.keys(utm).length ? <P><b>Campaign:</b></P> : null}
      {Object.entries(utm).map(([k, v]) => <P key={k}>{k}: {v}</P>)}
    </Layout>
  );
}
