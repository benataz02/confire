import type { Page } from "playwright-core";

// The product snapshots the site shows (spec 2026-11-11 §9): each is a screen of the demo workspace
// (`bun run seed:demo`), captured by scripts/snapshots.ts in Morning and Evening. `<slug>` is a
// solution's main shot, `<slug>-1..3` its three benefits' (src/components/Snapshot.astro).

export type Demo = {
  slug: string; staff: { email: string; password: string }; portal: { email: string; password: string };
  modelId: string; quotationId: string; configId: string; quotedId: string; orderedId: string; reportId: string; threadId: string;
};
export type Shot = {
  name: string;
  /** which app, signed in as whom: staff on :5173, the customer on :5180 */
  app: "staff" | "portal";
  path: (d: Demo) => string;
  /** brings the page to the state shown, after it settled */
  prepare?: (page: Page, d: Demo) => Promise<void>;
  /** a part of the 1280×800 page, in CSS pixels; the whole viewport without one */
  clip?: { x: number; y: number; width: number; height: number };
  /** live SAP answers, by procedure path (`quotations/timeline/documents`): the demo's agent answers nothing */
  fixtures?: Record<string, unknown>;
};

/** UI5's section tabs scroll a long object page; a fixed wheel over the content is the same in both schemes. */
const scroll = (px: number) => async (page: Page) => {
  await page.mouse.move(640, 560);
  await page.mouse.wheel(0, px);
  await page.waitForTimeout(700);
};
const tab = (text: string) => async (page: Page) => {
  await page.getByText(text, { exact: true }).first().click();
  await page.waitForTimeout(700);
};
const assistant = async (page: Page) => {
  await page.locator("ui5-shellbar-item, ui5-button").filter({ has: page.locator('[name="da"], [icon="da"]') }).first().click().catch(async () => {
    await page.locator('[icon="da"]').first().click();
  });
  await page.waitForTimeout(1200);
};

// What SAP made of the demo's quotations: illustrative, as everything in the workspace.
const chain = (cardCode = "C10482") => ({
  quotations: [{
    current: true,
    quotation: { entity: "Quotations", docEntry: 10455, docNum: 10455, docDate: "2026-10-28", docTotal: 31480, docStatus: "bost_Close", cardCode },
    chain: [{ entity: "Orders", docEntry: 5120, docNum: 5120, docDate: "2026-11-05", docTotal: 31480, docStatus: "bost_Open", cardCode }],
  }],
});
const AGENT = {
  latestVersion: "1.4.0", version: "1.4.0", companyDb: "DEMO", services: { b1: true, beas: true, print: { gateway: true, crystal: false } },
  pairingPending: false, printEngine: "gateway", paired: true, connected: true, updateAvailable: false, lastOkAt: null, error: null, // a Date would need oRPC's meta; "—" reads fine
};
const PORTAL_HOME = {
  "home/progress": { changed: false },
  "home/documents": { recent: [] },
};
const REPORT = {
  readAt: "2026-11-12T08:00:00.000Z", company: "DEMO", currency: "EUR", warnings: [],
  datasets: { inv: { rows: 214, partial: null, fellBack: false } },
  widgets: [
    { kind: "kpi", title: "Invoiced this year", format: "money", value: 1284650, compare: 1102300, deviation: 0.165, target: null },
    { kind: "kpi", title: "Open quotations", format: "money", value: 412900, compare: null, deviation: null, target: null },
    { kind: "chart", title: "Invoiced by month", size: "wide", chart: "bar", dimension: "month",
      measures: [{ key: "total", label: "Invoiced", format: "money" }],
      rows: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov"].map((month, i) =>
        ({ month, total: [96, 104, 121, 98, 132, 117, 84, 91, 139, 158, 145][i]! * 1000 })) },
    { kind: "table", title: "Top customers", columns: ["Customer", "Invoiced"], groupBy: [], partial: false, total: null,
      rows: [["Nordic Handling AS", 186420], ["Baltic Pack Logistics", 154300], ["Rhein Paletten GmbH", 121870], ["Atlas Agro Coop", 98560]]
        .map(([c, v]) => ({ Customer: c, Invoiced: v })) },
  ],
};

// ponytail: a posted quotation's form reads SAP live (`quotations/get`), which the demo's agent does not answer;
// give the quotedId/orderedId shots a `quotations/get` fixture (a QuotationView) if their form comes up empty.
export const SHOTS: Shot[] = [
  // AI auto-configuration: the configuration a customer's email filled, ✦ on each value read.
  { name: "ai-quoting", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}` },
  { name: "ai-quoting-1", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}`, clip: { x: 272, y: 220, width: 736, height: 330 } },
  { name: "ai-quoting-2", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}`, prepare: scroll(420), clip: { x: 272, y: 52, width: 744, height: 460 } },
  { name: "ai-quoting-3", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}`, clip: { x: 1016, y: 220, width: 264, height: 580 } },
  // Configurator: the parameters, the candidates priced per quantity, the model builder.
  { name: "configurator", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}`, prepare: scroll(420) },
  { name: "configurator-1", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}`, prepare: scroll(820), clip: { x: 272, y: 52, width: 1008, height: 460 } },
  { name: "configurator-2", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}`, prepare: scroll(1500), clip: { x: 272, y: 52, width: 1008, height: 560 } },
  { name: "configurator-3", app: "staff", path: (d) => `/${d.slug}/models/${d.modelId}`, fixtures: { "entities/rows": { columns: [], rows: [] } } },
  // Quotations in SAP: the picks that become one quotation's lines, a quoted quotation, an ordered one.
  { name: "sap-quotations", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}`, prepare: scroll(1500) },
  { name: "sap-quotations-1", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotationId}/configurations/${d.configId}`, prepare: scroll(1150), clip: { x: 272, y: 52, width: 1008, height: 460 } },
  { name: "sap-quotations-2", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotedId}`, fixtures: { "quotations/timeline/documents": { quotations: [] }, "quotations/progress": { changed: false } }, clip: { x: 272, y: 52, width: 1008, height: 420 } },
  { name: "sap-quotations-3", app: "staff", path: (d) => `/${d.slug}/quotations/${d.orderedId}`, fixtures: { "quotations/timeline/documents": chain(), "quotations/progress": { changed: false } }, clip: { x: 272, y: 52, width: 1008, height: 420 } },
  // Customer portal: the client's home, a quotation, their quotations; staff's Quotations list.
  { name: "customer-portal", app: "portal", path: (d) => `/${d.slug}/`, fixtures: PORTAL_HOME },
  { name: "customer-portal-1", app: "portal", path: (d) => `/${d.slug}/quotations/${d.quotedId}` },
  { name: "customer-portal-2", app: "portal", path: (d) => `/${d.slug}/quotations` },
  { name: "customer-portal-3", app: "staff", path: (d) => `/${d.slug}/quotations` },
  // Project follow-up: one timeline from quotation to invoice, the same in the portal.
  { name: "project-tracking", app: "staff", path: (d) => `/${d.slug}/quotations/${d.orderedId}`, fixtures: { "quotations/timeline/documents": chain(), "quotations/progress": { changed: false } } },
  { name: "project-tracking-1", app: "portal", path: (d) => `/${d.slug}/quotations/${d.orderedId}`, fixtures: { "quotations/timeline/documents": chain(), "quotations/progress": { changed: false } } },
  { name: "project-tracking-2", app: "staff", path: (d) => `/${d.slug}/quotations`, clip: { x: 272, y: 52, width: 1008, height: 420 } },
  { name: "project-tracking-3", app: "staff", path: (d) => `/${d.slug}/quotations/${d.quotedId}`, fixtures: { "quotations/timeline/documents": { quotations: [] }, "quotations/progress": { changed: false } } },
  // Reports: the report, its figures, the chat that made it.
  { name: "reports", app: "staff", path: (d) => `/${d.slug}/reports/${d.reportId}`, fixtures: { "reports/run": REPORT } },
  { name: "reports-1", app: "staff", path: (d) => `/${d.slug}/reports/${d.reportId}`, fixtures: { "reports/run": REPORT }, clip: { x: 272, y: 52, width: 1008, height: 260 } },
  { name: "reports-2", app: "staff", path: (d) => `/${d.slug}/reports/${d.reportId}`, fixtures: { "reports/run": REPORT }, clip: { x: 272, y: 300, width: 1008, height: 500 } },
  { name: "reports-3", app: "staff", path: (d) => `/${d.slug}/reports/${d.reportId}`, fixtures: { "reports/run": REPORT }, prepare: assistant },
  // Ask your SAP: the chat with a total computed by SAP and a proposed change; External AI.
  { name: "ask-your-sap", app: "staff", path: (d) => `/${d.slug}/quotations`, prepare: assistant },
  { name: "ask-your-sap-1", app: "staff", path: (d) => `/${d.slug}/quotations`, prepare: assistant, clip: { x: 860, y: 52, width: 420, height: 420 } },
  { name: "ask-your-sap-2", app: "staff", path: (d) => `/${d.slug}/quotations`, prepare: assistant, clip: { x: 860, y: 380, width: 420, height: 420 } },
  { name: "ask-your-sap-3", app: "staff", path: (d) => `/${d.slug}/settings`, prepare: tab("Assistant") },
  // Security: the SAP agent, paired.
  { name: "security-1", app: "staff", path: (d) => `/${d.slug}/settings`, fixtures: { "sap/agentStatus": AGENT }, clip: { x: 272, y: 52, width: 1008, height: 560 } },
];
