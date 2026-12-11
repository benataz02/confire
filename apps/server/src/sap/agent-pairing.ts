import { createHash, randomBytes, randomInt } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { Hono } from "hono";
import * as Sentry from "@sentry/bun";
import { z } from "zod";
import { and, eq, gt, like } from "drizzle-orm";
import { db, organization, sapConnection, verification } from "@confire/db";
import { agentPost } from "@confire/b1";
import { adoptCompany, agentTarget, tenantConnector, type Connector } from "./b1.ts";
import { forget, put } from "./sap-cache.ts";
import { CALC_PRICE_UDF, CONFIG_UDF, DEDUP_UDF } from "../configurator/config-quote.ts";
import { ITEM_UDF } from "../entities/doc-copy.ts";
import { agentHost, cloudflareConfig, provisionAgent } from "./cloudflare.ts";
import { encryptSecret } from "../platform/crypto.ts";
import { readCapped } from "../files/files.ts";
import { authUrl, domainOf } from "../platform/tenant.ts";

// Pairing (spec 2026-10-21 §4): Confire shows a one-time code, the Go agent on the SAP server
// redeems it for its secret and tunnel token. Nobody copies a secret, and the SAP credentials never
// leave the box — the agent sends its company's name and nothing else.

const CODE_TTL_MS = 60 * 60_000;
/** Crockford base32: no I, L, O or U, so nothing on the screen reads as something else. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PREFIX = "agent-pair:";

/** Crockford's decoding: any case, I and L read as 1, O as 0, hyphens and spaces ignored. */
export const normalizeCode = (raw: string) =>
  raw.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");

const codeKey = (code: string) => `${PREFIX}${createHash("sha256").update(normalizeCode(code)).digest("hex")}`;

/** A fresh code, `XXXX-XXXX`, valid an hour, in Better Auth's `verification` table (identifier =
 *  the code's hash, value = the tenant) — no table of its own. It replaces the tenant's earlier
 *  ones, so only the code on the screen works.
 *  ponytail: no rate limit on redeem. 40 bits against a handful of live codes is ~10¹¹ guesses on
 *  average; add a per-IP limit if codes ever live longer or get shorter. */
export async function issuePairingCode(tenantId: string) {
  const raw = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  await db.transaction(async (tx) => {
    await tx.delete(verification).where(and(like(verification.identifier, `${PREFIX}%`), eq(verification.value, tenantId)));
    await tx.insert(verification).values({ id: crypto.randomUUID(), identifier: codeKey(raw), value: tenantId, expiresAt });
  });
  return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt };
}

export const PairBody = z.object({
  code: z.string().max(32),
  port: z.number().int().min(1).max(65535),
  version: z.string().max(64),
  companyDb: z.string().trim().min(1).max(100),
});

/** A refusal the agent shows its user as is. */
class PairingError extends Error {
  constructor(readonly status: 400 | 404 | 503, message: string) {
    super(message);
  }
}

/**
 * Redeem a code: the tunnel (or, in dev, a localhost URL), a new agent secret, the row, the company.
 * The code is claimed by deleting it — two concurrent redeems cannot both get the row — and put back
 * if anything after that fails, so the agent can simply retry: provisioning is safe to repeat.
 * A re-pair replaces the secret and retires the old tunnel, so a forgotten old server stops serving.
 */
export async function redeemPairing(body: z.infer<typeof PairBody>) {
  const cf = cloudflareConfig();
  // DOMAIN without Cloudflare is a misconfigured deployment: never store a localhost URL there.
  if (!cf && domainOf(process.env.DOMAIN))
    throw new PairingError(503, "This Confire server cannot pair agents yet (CF_API_TOKEN is not set).");

  const [claimed] = await db.delete(verification).where(eq(verification.identifier, codeKey(body.code))).returning();
  if (!claimed || claimed.expiresAt < new Date())
    throw new PairingError(404, "This pairing code is wrong or has expired. Create a new one in Confire.");
  const tenantId = claimed.value;
  try {
    const [org] = await db.select({ slug: organization.slug }).from(organization).where(eq(organization.id, tenantId)).limit(1);
    if (!org) throw new PairingError(404, "This workspace no longer exists.");
    const [current] = await db.select({ agentUrl: sapConnection.agentUrl, tunnelId: sapConnection.tunnelId })
      .from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
    const net = cf
      ? await provisionAgent(cf, {
        slug: org.slug, host: agentHost(cf, tenantId, current?.agentUrl ?? null), port: body.port,
        oldTunnelId: current?.tunnelId ?? null,
      })
      : { agentUrl: `http://localhost:${body.port}`, tunnelId: null, token: null };

    const secret = randomBytes(32).toString("base64url");
    const row = {
      tenantId, agentUrl: net.agentUrl, secret: encryptSecret(secret), tunnelId: net.tunnelId,
      status: "ok" as const, lastError: null,
    };
    await db.insert(sapConnection).values(row).onConflictDoUpdate({ target: sapConnection.tenantId, set: row });
    await adoptCompany(tenantId, body.companyDb);
    return { slug: org.slug, agentUrl: net.agentUrl, secret, tunnelToken: net.token };
  } catch (e) {
    await db.insert(verification).values(claimed).catch(() => {});
    throw e;
  }
}

// ---- The bundled build -------------------------------------------------------------------------
// CI builds the Windows exe into the image beside its VERSION (apps/server/Dockerfile); dev has
// neither, so the download is a 404 and nothing is ever "behind".

/** The agent's stamp slot (apps/agent/main.go `stamp`): its marker, then 256 spaces for a URL. */
const STAMP_MARKER = "CONFIRE-SERVER-STAMP:";
const STAMP = Buffer.from(STAMP_MARKER + " ".repeat(256));

/** The exe with `server` written into its stamp slot, so the agent pairs with the server it was
 *  downloaded from. null when the slot is not there exactly once (an older build) or the URL does
 *  not fit. */
function stampServer(exe: Buffer, server: string): Buffer | null {
  const at = exe.indexOf(STAMP);
  const url = Buffer.from(server);
  if (at < 0 || exe.indexOf(STAMP, at + 1) >= 0 || url.length > 256) return null;
  const out = Buffer.from(exe);
  url.copy(out, at + STAMP_MARKER.length);
  return out;
}

/** cloudflared's metrics under `bun run dev:pair` (scripts/pair-relay.ts METRICS). */
const QUICK_TUNNEL_METRICS = "127.0.0.1:20249";

/** The server an agent downloaded here should pair with: production's own address; in dev the one
 *  the download came through (`dev:pair`'s quick tunnel, a LAN IP). A download on this machine
 *  (localhost, which Vite's proxy also turns every host into) runs on the SAP server, where localhost
 *  is not this machine: it gets `dev:pair`'s tunnel while one is open, else this machine's LAN
 *  address. */
async function pairServer(req: Request): Promise<string | null> {
  if (domainOf(process.env.DOMAIN)) return authUrl;
  const proto = req.headers.get("x-forwarded-proto") || new URL(req.url).protocol.slice(0, -1);
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  try {
    const u = new URL(`${proto}://${host}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!isLoopback(u.hostname)) return u.origin;
    const tunnel = await fetch(`http://${QUICK_TUNNEL_METRICS}/quicktunnel`, { signal: AbortSignal.timeout(1000) })
      .then((r) => r.json() as Promise<{ hostname?: string }>).then((j) => j.hostname, () => undefined);
    if (tunnel) return `https://${tunnel}`;
    u.hostname = lanAddress() ?? u.hostname;
    return u.origin;
  } catch {
    return null;
  }
}

const isLoopback = (h: string) => h === "localhost" || h.endsWith(".localhost") || h.startsWith("127.") || h === "[::1]";

/** This machine's LAN IPv4: the first one off loopback and Docker's bridges.
 *  ponytail: dev only, first match wins, and a firewall may refuse the box; `dev:pair` is the way
 *  that always works. */
function lanAddress(): string | null {
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    if (/^(docker|br-|veth|virbr)/.test(name)) continue;
    const a = addrs?.find((x) => x.family === "IPv4" && !x.internal);
    if (a) return a.address;
  }
  return null;
}

const DIST = new URL("../../../agent/dist/", import.meta.url).pathname;

const bundledAgentVersion: string | null = (() => {
  try { return readFileSync(`${DIST}VERSION`, "utf8").trim() || null; } catch { return null; }
})();

/** `a` is a later build than `b`. Versions are `YYYY.MM.DD.<CI run>`; `dev` is never behind. */
export function isNewer(a: string | null | undefined, b: string | null | undefined): boolean {
  const parse = (v: string | null | undefined) => (v && /^\d+(\.\d+)*$/.test(v) ? v.split(".").map(Number) : null);
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

type Health = {
  ok: boolean; version: string; companyDb: string;
  // An agent before Direct printing sends the entities its layouts print; a newer one its engines.
  services: { b1: boolean; beas: boolean; print: unknown };
};
type AgentServices = { b1: boolean; beas: boolean; print: { gateway: boolean; crystal: boolean } };

/** The print engines an agent's /health reports, from either shape: an old agent's entity list
 *  means the Gateway is set up when it names any, and it never has Direct. */
function printServices(p: unknown): { gateway: boolean; crystal: boolean } {
  if (Array.isArray(p)) return { gateway: p.length > 0, crystal: false };
  const o = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
  return { gateway: o.gateway === true, crystal: o.crystal === true };
}

const servicesOf = (h: Health | null): AgentServices | null =>
  h?.services ? { b1: h.services.b1, beas: h.services.beas, print: printServices(h.services.print) } : null;

/** Confire's UDFs in a SAP company: the dedup key on quotations (createQuote) and on business
 *  partners (portal onboarding), and a configured part's code on document lines (buildQuoteLines,
 *  planCopy). B1 adds a marketing document's UDF to every document of its kind — OQUT's to ORDR,
 *  OINV…, QUT1's to RDR1, INV1… — so one row per kind is the whole install. */
export const CONFIRE_UDFS = [
  { TableName: "OQUT", Name: DEDUP_UDF.slice(2), Type: "db_Alpha", Size: 64, Description: "Confire key" },
  { TableName: "OCRD", Name: DEDUP_UDF.slice(2), Type: "db_Alpha", Size: 64, Description: "Confire key" },
  // B1's ItemCode is 50 characters.
  { TableName: "QUT1", Name: ITEM_UDF.slice(2), Type: "db_Alpha", Size: 50, Description: "Confire item code" },
  // A configuration's id (uuid): which configuration each quotation line came from.
  { TableName: "QUT1", Name: CONFIG_UDF.slice(2), Type: "db_Alpha", Size: 36, Description: "Confire configuration" },
  // The configuration's price for the line, beside the UnitPrice the salesperson may type over.
  { TableName: "QUT1", Name: CALC_PRICE_UDF.slice(2), Type: "db_Float", SubType: "st_Price", Description: "Confire calculated price" },
];

const udfsMade = new Map<string, Promise<void>>();

/** Make whatever of CONFIRE_UDFS the agent's company lacks — once per company per process, so the
 *  status page's polling costs SAP nothing after the first. A failure is logged and tried again on
 *  the next status read; until then the quote and onboarding pre-checks say which UDF is missing.
 *  ponytail: unverified (spec §16) — B1 may refuse a UDF on a table other sessions hold open; the
 *  retry on the next read is the whole answer for now. */
export function ensureUdfs(tenantId: string, conn: Connector): Promise<void> {
  const key = `${tenantId}|${conn.companyDb}`;
  const known = udfsMade.get(key);
  if (known) return known;
  const made = (async () => {
    let created = false;
    for (const u of CONFIRE_UDFS) {
      const { data } = await conn.b1.readEntitySet("UserFieldsMD", {
        filter: `TableName eq '${u.TableName}' and Name eq '${u.Name}'`, select: ["FieldID"], top: 1,
      });
      if ((data as { value?: unknown[] }).value?.length) continue;
      await conn.b1.createEntity("UserFieldsMD", u, { prefer: "no-content" });
      created = true;
    }
    // A stored schema never expires on its own: without this the new fields stay unknown to it.
    if (created) await forget(tenantId, { kind: "schema" });
  })();
  udfsMade.set(key, made);
  made.catch((e) => {
    udfsMade.delete(key);
    console.error(`[udfs] ${tenantId} ${conn.companyDb}:`, e);
    Sentry.captureException(e);
  });
  return made;
}

/**
 * Is the agent there, and does SAP answer through it? `/health` first (version, company, what is
 * configured), then the CompanyService_GetAdminInfo read `tenantCurrency` makes, so green means B1
 * itself answered — and the local currency is filled while at it, and Confire's UDFs made
 * (ensureUdfs). The onboarding page polls this instead of trusting that a row exists.
 */
export async function agentStatus(tenantId: string) {
  const [row] = await db.select({ lastOkAt: sapConnection.lastOkAt, companyDb: sapConnection.companyDb, printEngine: sapConnection.printEngine })
    .from(sapConnection).where(eq(sapConnection.tenantId, tenantId)).limit(1);
  // A code on screen that no agent has redeemed yet: Settings watches it turn false.
  const [pending] = await db.select({ id: verification.id }).from(verification)
    .where(and(like(verification.identifier, `${PREFIX}%`), eq(verification.value, tenantId), gt(verification.expiresAt, new Date())))
    .limit(1);
  const base = {
    latestVersion: bundledAgentVersion, companyDb: row?.companyDb ?? null,
    services: null as AgentServices | null, beasError: null as string | null, pairingPending: !!pending, printEngine: row?.printEngine ?? "gateway",
  };
  if (!row) return { ...base, paired: false, connected: false, updateAvailable: false, lastOkAt: null, error: null };

  let health: Health | null = null;
  try {
    health = (await agentPost(await agentTarget(tenantId), "/health")) as Health;
    // Whether the Beas steps can move (lifecycle spec 2026-11-29): stored on every status read, so a workspace
    // that installs Beas later gets In production and Reclamation with no edit.
    await db.update(sapConnection).set({ beas: !!health.services?.beas }).where(eq(sapConnection.tenantId, tenantId));
    if (health.companyDb) await adoptCompany(tenantId, health.companyDb);
    const conn = await tenantConnector(tenantId);
    // Beas is a service of its own behind the same agent: SAP can answer while Beas does not. One row,
    // beside the B1 read; its failure is Beas' alone (`beasError`), never the connection's.
    const beasCheck = health.services?.beas
      ? conn.beas.readEntitySet("Workorder", { select: ["DocEntry"], orderby: "DocEntry", top: 1, skip: 0 })
        .then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e)))
      : Promise.resolve(null);
    const { data } = await conn.b1.readEntitySet("CompanyService_GetAdminInfo");
    // Off the status's path: a UDF alters every table of its kind, which can take SAP a while.
    void ensureUdfs(tenantId, conn);
    const cur = (data as { LocalCurrency?: unknown } | null)?.LocalCurrency;
    const lastOkAt = new Date();
    if (typeof cur === "string" && cur) await put(tenantId, "currency", [{ key: "", data: cur }], { company: conn.companyDb });
    await db.update(sapConnection).set({ status: "ok", lastOkAt, lastError: null }).where(eq(sapConnection.tenantId, tenantId));
    return {
      ...base, paired: true, connected: true, companyDb: health.companyDb, services: servicesOf(health),
      updateAvailable: isNewer(bundledAgentVersion, health.version), lastOkAt, error: null, beasError: await beasCheck,
    };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.update(sapConnection).set({ status: "error", lastError: error }).where(eq(sapConnection.tenantId, tenantId));
    return {
      ...base, paired: true, connected: false, services: servicesOf(health),
      updateAvailable: isNewer(bundledAgentVersion, health?.version), lastOkAt: row.lastOkAt, error,
    };
  }
}

/** The staff process's two routes for the agent. Plain Hono, like files.ts: the caller of `pair` is
 *  the Go agent, not a browser, and the code is its only credential; the download is a link and
 *  public (the exe holds no secret). */
export function agentRoutes(): Hono {
  const app = new Hono();

  app.post("/api/agent/pair", async (c) => {
    const raw = await readCapped(c.req.raw, 4096);
    let json: unknown = null;
    try { json = raw ? JSON.parse(raw.toString("utf8")) : null; } catch { /* refused below */ }
    const body = PairBody.safeParse(json);
    if (!body.success) return c.json({ message: "Not a pairing request." }, 400);
    try {
      return c.json(await redeemPairing(body.data));
    } catch (e) {
      if (e instanceof PairingError) return c.json({ message: e.message }, e.status);
      console.error("[agent pair]", e);
      Sentry.captureException(e);
      return c.json({ message: "Pairing failed on the Confire server. The code is still valid — try again in a minute." }, 500);
    }
  });

  app.get("/download/confire-agent.exe", async (c) => {
    const exe = Bun.file(`${DIST}confire-agent.exe`);
    if (!(await exe.exists())) return c.text("No agent build on this server.", 404);
    const raw = Buffer.from(await exe.arrayBuffer());
    const server = await pairServer(c.req.raw);
    const body = (server ? stampServer(raw, server) : null) ?? raw;
    return new Response(new Uint8Array(body.buffer as ArrayBuffer, body.byteOffset, body.byteLength), {
      headers: {
        "Content-Type": "application/vnd.microsoft.portable-executable",
        "Content-Disposition": `attachment; filename="confire-agent.exe"`,
        "Cache-Control": "no-cache",
      },
    });
  });

  return app;
}

// ponytail: assert-based self-check — `bun apps/server/src/sap/agent-pairing.ts`.
if (import.meta.main) {
  const exe = Buffer.concat([Buffer.from("MZ…"), STAMP, Buffer.from("…end")]);
  const out = stampServer(exe, "https://abc.trycloudflare.com")!;
  assert.equal(out.length, exe.length);
  assert.ok(out.includes(STAMP_MARKER + "https://abc.trycloudflare.com "));
  assert.ok(exe.includes(STAMP)); // the dist file's bytes stay unstamped
  assert.equal(stampServer(out, "https://x"), null); // no slot left
  assert.equal(stampServer(Buffer.concat([exe, STAMP]), "https://x"), null); // two slots
  assert.equal(stampServer(exe, "https://" + "x".repeat(300)), null);
  console.log("agent-pairing self-check ok");
  process.exit(0);
}
