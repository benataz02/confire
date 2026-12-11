// Perf lane A2: the staff API on :3200 against `confire_test`, a mock SAP agent beside it, and an
// idempotent seed of one `t<hex>` tenant (ids in .perf/seed.json). The SPA's static files are
// the probe's (probe.mjs --dist), so one server measures any build.
//
//   NODE_ENV=production taskset -c 8-11 bun --env-file=/home/benataz02/dev/confire/.env scripts/perf/web/serve.ts
//
// Env is fixed up before any server module loads, as scripts/test-preload.ts does for tests.
for (const k of ["RESEND_API_KEY", "RESEND_ADMIN_KEY", "ANTHROPIC_API_KEY", "CF_API_TOKEN", "MICROSOFT_CLIENT_SECRET",
  "SENTRY_DSN", "THEIRSTACK_API_KEY", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "GOOGLE_CLIENT_SECRET"]) delete process.env[k];
{
  const url = new URL(process.env.DATABASE_URL!);
  if (!url.pathname.endsWith("_test")) url.pathname += "_test";
  process.env.DATABASE_URL = url.toString();
}
process.env.TICKETBAI_SEND = "off";
// NODE_ENV=production goes on the command line: set here, Bun has already compiled JSX for jsxDEV.
if (process.env.NODE_ENV !== "production") throw new Error("run with NODE_ENV=production");

const SEED = new URL("../../../.perf/seed.json", import.meta.url).pathname;
const PORT = 3200;

const { eq, sql } = await import("drizzle-orm");
const { db, configModel, configuration, notification, organization, portalCompany, request } = await import("@confire/db");
const { current_database } = (await db.execute(sql`select current_database()`)).rows[0] as { current_database: string };
console.log("database:", current_database);
if (current_database !== "confire_test") throw new Error(`refusing to seed ${current_database}`);

const prev = await Bun.file(SEED).json().catch(() => null) as Seed | null;
const alive = prev && (await db.select().from(organization).where(eq(organization.id, prev.tenantId))).length > 0;

const harness = await import("../../../apps/server/test/harness.ts");
// The tenant has the CRM add-on, so the CRM pages render (no outside call happens on load).
if (alive) await harness.setTestLicense(prev!.tenantId, { crmSince: new Date() });
const { connectTenant, startMockAgent } = await import("../../../apps/server/test/mock-agent.ts");
const { model: FIXTURE } = await import("../../../packages/config-engine/test/fixture.ts");
const { put, fill } = await import("../../../apps/server/src/sap/sap-cache.ts");

type Seed = { tenantId: string; slug: string; userId: string; email: string; cookie: string; models: { test: string; fixture: string }; configId: string; configs: number };

const N_CONFIGS = 2000;
const STEPS = ["draft", "draft", "draft", "quoted", "quoted", "ordered", "delivered", "invoiced", "declined"] as const;
const CUSTOMERS = Array.from({ length: 60 }, (_, i) => ({ cardCode: `C${String(i + 1).padStart(5, "0")}`, cardName: `Customer ${i + 1} S.L.` }));

let seed: Seed;
if (alive) {
  seed = { ...prev!, cookie: await harness.portalSignIn(prev!.email) };
  console.log(`reusing tenant ${seed.slug}`);
} else {
  const { tenantId, slug } = await harness.makeTenant();
  const u = await harness.makeUser("admin", tenantId);
  const [test] = await db.insert(configModel).values({ tenantId, name: "Cable", definition: harness.TEST_MODEL }).returning();
  const [fixture] = await db.insert(configModel).values({ tenantId, name: FIXTURE.name, definition: FIXTURE }).returning();
  await db.insert(portalCompany).values({ tenantId, cardCode: CUSTOMERS[0]!.cardCode, cardName: CUSTOMERS[0]!.cardName, cardType: "cCustomer" });
  // One configuration per SAP quotation (posted: its pointer, one DocEntry each) or staff draft; a portal customer's
  // on its request, which keeps where the order stands (spec 2026-12-11-no-quotation-table-design.md).
  const requests: (typeof request.$inferInsert)[] = [];
  const blocks: (typeof configuration.$inferInsert)[] = [];
  const add = (i: number, step: (typeof STEPS)[number] | "accepted", o: { itemCode: string; fromPortal?: boolean; docEntry: number; customer: (typeof CUSTOMERS)[number]; block: Omit<typeof configuration.$inferInsert, "tenantId"> }) => {
    const configId = crypto.randomUUID();
    const posted = step !== "draft" && step !== "declined";
    const pointer = posted ? { b1DocEntry: o.docEntry, b1Company: "SBODEMO" } : {};
    let requestId: string | null = null;
    if (o.fromPortal) {
      requestId = crypto.randomUUID();
      requests.push({
        id: requestId, tenantId, status: step, cardCode: o.customer.cardCode, cardName: o.customer.cardName, createdBy: u.userId,
        header: { CardCode: o.customer.cardCode, NumAtCard: `PO-${i + 1}` }, lines: [{ ItemCode: o.itemCode, Quantity: 1, U_CF_Config: configId }],
        ...pointer, ...(posted ? { quotedAt: new Date() } : {}),
      });
    }
    blocks.push({ id: configId, tenantId, requestId, ...(posted ? pointer : {}), ...o.block });
    return configId;
  };
  for (let i = 0; i < N_CONFIGS; i++) {
    const fx = i % 2 === 0;
    add(i, STEPS[i % STEPS.length]!, {
      docEntry: i + 1, customer: CUSTOMERS[i % CUSTOMERS.length]!, itemCode: (fx ? FIXTURE : harness.TEST_MODEL).pricing.quoteItemCode,
      block: {
        modelId: fx ? fixture!.id : test!.id, name: `${fx ? "Cable assembly" : "Cable"} #${i + 1}`, createdBy: u.userId,
        entries: fx ? { material: i % 4 ? "steel" : "alu", section: 16, coated: i % 3 === 0, ...(i % 3 === 0 ? { color: "black" } : {}) } : { material: "steel" },
        batches: fx ? [100, 500, 1000] : [100, 500],
      },
    });
  }
  // 100 customers' requests from the portal, beside staff's quotations.
  for (let i = 0; i < 100; i++) {
    add(i, (["draft", "draft", "quoted", "accepted"] as const)[i % 4]!, {
      fromPortal: true, docEntry: N_CONFIGS + i + 1, customer: CUSTOMERS[0]!, itemCode: FIXTURE.pricing.quoteItemCode,
      block: { modelId: fixture!.id, name: `Request #${i + 1}`, createdBy: u.userId, entries: { material: "steel", section: 10 }, batches: [100] },
    });
  }
  await db.insert(request).values(requests);
  for (let i = 0; i < blocks.length; i += 500) await db.insert(configuration).values(blocks.slice(i, i + 500));
  // 40 bell rows, half unread, pointing at real requests.
  await db.insert(notification).values(Array.from({ length: 40 }, (_, i) => ({
    tenantId, userId: u.userId, type: "quotation.comment", params: { quotationNum: 10_001 + i, actorName: "Erik Lund", note: "Can you check the coating?" },
    path: `/Requests/${requests[i % requests.length]!.id}`, createdAt: new Date(Date.now() - i * 600_000), ...(i % 2 ? { readAt: new Date() } : {}),
  })));
  seed = { tenantId, slug, userId: u.userId, email: u.email, cookie: u.cookie, models: { test: test!.id, fixture: fixture!.id }, configId: blocks[0]!.id!, configs: N_CONFIGS };
  console.log(`seeded tenant ${slug}: ${N_CONFIGS} quotations, 100 from the portal, 40 notifications`);
}
await Bun.write(SEED, JSON.stringify(seed, null, 2));

// The mock agent's B1: 500 quotations and 500 business partners. In memory, so rebuilt every start.
const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
const store = {
  Quotations: Array.from({ length: 500 }, (_, i) => ({
    DocEntry: i + 1, DocNum: 10_001 + i, CardCode: CUSTOMERS[i % 60]!.cardCode, CardName: CUSTOMERS[i % 60]!.cardName,
    DocDate: day(i % 330), DocDueDate: day((i % 330) + 30), NumAtCard: `PO-${4000 + i}`, SalesPersonCode: (i % 5) + 1,
    DocumentStatus: i % 3 ? "bost_Open" : "bost_Close", DocTotal: 1000 + i * 37.5, DocCurrency: "EUR", Comments: "",
    DocumentLines: [{ LineNum: 0, ItemCode: "CABLE-CFG", ItemDescription: "Cable assembly", Quantity: 100, Price: 10 }],
  })),
  BusinessPartners: Array.from({ length: 500 }, (_, i) => ({
    CardCode: `C${String(i + 1).padStart(5, "0")}`, CardName: `Customer ${i + 1} S.L.`, CardType: i % 7 ? "cCustomer" : "cLid",
    Phone1: `+34 943 ${String(100000 + i)}`, EmailAddress: `buyer${i + 1}@customer.example`, City: ["Donostia", "Bilbao", "Irun", "Eibar"][i % 4],
    Currency: "EUR", Frozen: "tNO", SalesPersonCode: (i % 5) + 1,
  })),
  SalesPersons: Array.from({ length: 5 }, (_, i) => ({ SalesEmployeeCode: i + 1, SalesEmployeeName: `Sales ${i + 1}` })),
  PriceLists: [{ PriceListNo: 1, PriceListName: "Base price list" }, { PriceListNo: 2, PriceListName: "Distributors" }],
};
const agent = startMockAgent(store);
await connectTenant(seed.tenantId, agent);

// What the agent would have cached: the entity list, the read entities' schemas, the currency, price list 1.
const str = (name: string, extra: object = {}) => ({ name, kind: "string", edmType: "Edm.String", ...extra });
const num = (name: string, extra: object = {}) => ({ name, kind: "number", edmType: "Edm.Int32", ...extra });
const date = (name: string) => ({ name, kind: "date", edmType: "Edm.DateTime" });
const company = "SBODEMO";
await put(seed.tenantId, "currency", [{ key: "", data: "EUR" }], { company });
const ref = (name: string, table: string, label: string) => ({ name, entityType: name, table, label, entityClass: "standard" });
await put(seed.tenantId, "entity_list", [{ key: "", data: [
  ref("Quotations", "OQUT", "Sales Quotations"), ref("Orders", "ORDR", "Sales Orders"), ref("DeliveryNotes", "ODLN", "Deliveries"),
  ref("Invoices", "OINV", "A/R Invoices"), ref("BusinessPartners", "OCRD", "Business Partners"), ref("Items", "OITM", "Items"),
  ref("SalesPersons", "OSLP", "Sales Employees"), ref("PriceLists", "OPLN", "Price Lists"),
] }], { company });
await put(seed.tenantId, "schema", [
  { key: "SalesPersons", data: { ...ref("SalesPersons", "OSLP", "Sales Employees"), keys: ["SalesEmployeeCode"], fields: [num("SalesEmployeeCode"), str("SalesEmployeeName")] } },
  { key: "PriceLists", data: { ...ref("PriceLists", "OPLN", "Price Lists"), keys: ["PriceListNo"], fields: [num("PriceListNo"), str("PriceListName")] } },
  { key: "Quotations", data: {
    name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "standard", keys: ["DocEntry"],
    fields: [
      num("DocEntry"), num("DocNum"), str("CardCode", { lookup: { entitySet: "BusinessPartners", keyField: "CardCode" } }), str("CardName"),
      date("DocDate"), date("DocDueDate"), str("NumAtCard"), num("SalesPersonCode", { lookup: { entitySet: "SalesPersons", keyField: "SalesEmployeeCode" } }),
      { name: "DocumentStatus", kind: "enum", edmType: "SAPB1.BoStatus", options: [{ value: "bost_Open", label: "Open" }, { value: "bost_Close", label: "Closed" }] },
      { ...num("DocTotal"), edmType: "Edm.Double" }, str("DocCurrency"), str("Comments"),
      { name: "DocumentLines", kind: "collection", edmType: "Collection(SAPB1.DocumentLine)", fields: [num("LineNum"), str("ItemCode"), str("ItemDescription"), { ...num("Quantity"), edmType: "Edm.Double" }, { ...num("Price"), edmType: "Edm.Double" }] },
    ],
  } },
  { key: "BusinessPartners", data: {
    name: "BusinessPartners", entityType: "BusinessPartner", table: "OCRD", label: "Business Partners", entityClass: "standard", keys: ["CardCode"],
    fields: [
      str("CardCode"), str("CardName"),
      { name: "CardType", kind: "enum", edmType: "SAPB1.BoCardTypes", options: [{ value: "cCustomer", label: "Customer" }, { value: "cSupplier", label: "Vendor" }, { value: "cLid", label: "Lead" }] },
      str("Phone1"), str("EmailAddress"), str("City"), str("Currency"),
      { name: "Frozen", kind: "boolean", edmType: "SAPB1.BoYesNoEnum" }, num("SalesPersonCode", { lookup: { entitySet: "SalesPersons", keyField: "SalesEmployeeCode" } }),
    ],
  } },
], { company });
await fill(seed.tenantId, "price_list", "1", company, (async function* () {
  yield [{ ItemCode: "COND-steel", Price: 1.5 }, { ItemCode: "COND-alu", Price: 2.5 }, { ItemCode: "COAT-1", Price: 0.8 }];
})());

const entry = (await import("../../../apps/server/src/index.ts")).default;
const server = Bun.serve({ ...entry, port: PORT, idleTimeout: 120 });
console.log(`staff API on :${server.port}, mock agent ${agent.url}, tenant ${seed.slug}, pid ${process.pid}`);
// Stopped by PID (SIGTERM/SIGINT): close the listeners so nothing outlives the process.
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { server.stop(true); agent.stop(); process.exit(0); });
