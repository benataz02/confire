import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { aiAction, assistantSettings, configMasterdata, configModel, configModelVersion, configuration, db, member, quotation, quotationEvent } from "@confire/db";
import { starterModel } from "@confire/config-engine";
import { createMCPClient } from "@tanstack/ai-mcp";
import { ToolInputRequiredError } from "@tanstack/ai-mcp/server";
import type { AnyServerTool } from "@tanstack/ai";
import { auth, TENANT_CLAIM } from "../platform/auth.ts";
import { mcpUrl, TENANT_HEADER } from "../platform/tenant.ts";
import { CONFIGURATOR_TOOLS, manyMessage, MCP_TOOL_NAMES, mcpToolNames, mcpTools, proposalMessage } from "./tools.ts";
import type { Effective } from "@confire/db/license";
import { MASTERDATA_TOOLS, MODEL_TOOLS } from "./model-tools.ts";
import { makeQuotation, makeTenant, makeUser, seedCache, TEST_MODEL, call, tenantHeaders } from "../../test/harness.ts";
import { router } from "../orpc/router.ts";
import { connectTenant, startMockAgent, type MockAgent } from "../../test/mock-agent.ts";

// MCP (assistant spec §4.10): the bearer token's user and workspace, the switch, the tool surface, and
// the approval path — no SAP write without the user's accept.

// The tool surface is code: it holds without a database.
test("the MCP tool set is the chat's, less the thread's, plus the confirmed writes — never b1.post", () => {
  const tools = mcpTools(() => ({ headers: new Headers() }));
  const names = tools.map((t) => t.name);
  expect(names).toEqual([...MCP_TOOL_NAMES]);
  for (const n of ["b1_post", "b1_post_many", "b1_write_many", "ask_user", "read_request", "extract_values", "propose_quotation", "configs_rows", "quotations_create", "quotations_patch", "requests_patch", "models_save", "models_remove", "masterdata_remove"]) expect(names).not.toContain(n);
  const hint = (k: string) => tools.filter((t) => (t.metadata as { annotations?: Record<string, boolean> } | undefined)?.annotations?.[k]).map((t) => t.name);
  const writes = ["configs_create", "configs_calculate", "configs_select", "b1_write", "b1_copy", "post_quotation", "model_edit", "model_restore", "masterdata_propose"];
  expect(names.filter((n) => !hint("readOnlyHint").includes(n))).toEqual(writes);
  expect(hint("destructiveHint")).toEqual(writes.filter((n) => n !== "configs_create"));
});

test("a proposal's confirmation is built from what will post: before → after per field", () => {
  expect(proposalMessage({
    op: "update", entity: "Orders", key: 5, etag: "e", payload: { Comments: "new" },
    changes: { Comments: { before: "old", after: "new" } }, title: "Change Orders 905",
  })).toBe("Change Orders 905 — post to SAP?\n• Comments: old → new");
});

test("a bulk confirmation lists every record, before → after, and those left as they are", () => {
  expect(manyMessage({
    op: "updateMany", entity: "Items", title: "Change 2 Items: U_B", fields: ["U_B"], unchanged: 1,
    rows: [{ key: "A1", etag: "e", before: [null], after: ["12"] }, { key: "A2", etag: "e", before: ["3"], after: ["4"] }],
  })).toBe("Change 2 Items: U_B — post to SAP?\n• A1 · U_B: — → 12\n• A2 · U_B: 3 → 4\n(1 already had these values)");
});

test("the MCP tool set follows the license: quotations are base, configured products need the Configurator", () => {
  const lic = (o: Partial<Effective>): Effective => ({ active: true, demo: false, configurator: true, portal: true, band: "l", ...o });
  const full = lic({});
  const baseOnly = lic({ configurator: false, portal: false });
  const configuratorOnly = lic({ portal: false });
  const ADMIN_ONLY = new Set<string>([...MODEL_TOOLS, ...MASTERDATA_TOOLS]);
  expect(mcpToolNames("admin", full)).toEqual([...MCP_TOOL_NAMES]);
  expect(mcpToolNames("staff", full)).toEqual(MCP_TOOL_NAMES.filter((n) => !ADMIN_ONLY.has(n)));
  expect(mcpToolNames("admin", baseOnly)).toEqual(BASE_TOOLS);
  expect(mcpToolNames("staff", baseOnly)).toEqual(mcpToolNames("admin", baseOnly));
  expect(mcpToolNames("admin", baseOnly)).toEqual(MCP_TOOL_NAMES.filter((n) => !CONFIGURATOR_TOOLS.has(n)));
  expect(mcpToolNames("admin", configuratorOnly)).toEqual([...MCP_TOOL_NAMES]);
});

const BASE_TOOLS = [
  "quotations_rows", "quotations_get", "timeline_list", "requests_rows", "requests_get", "home_overview", "entities_rows",
  "b1_find", "b1_schema", "beas_schema", "b1_read", "beas_read", "b1_write", "b1_copy", "post_quotation",
];

const EDMX = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices><Schema Namespace="SAPB1" xmlns="http://docs.oasis-open.org/odata/ns/edm">
  <ComplexType Name="DocumentLine">
    <Property Name="LineNum" Type="Edm.Int32"/><Property Name="ItemCode" Type="Edm.String"/>
    <Property Name="Quantity" Type="Edm.Double"/><Property Name="Price" Type="Edm.Double"/>
  </ComplexType>
  <EntityType Name="Document"><Key><PropertyRef Name="DocEntry"/></Key>
    <Property Name="DocEntry" Type="Edm.Int32"/><Property Name="DocNum" Type="Edm.Int32"/>
    <Property Name="CardCode" Type="Edm.String"/><Property Name="CardName" Type="Edm.String"/>
    <Property Name="Comments" Type="Edm.String"/><Property Name="DocTotal" Type="Edm.Double"/>
    <Property Name="DocumentLines" Type="Collection(SAPB1.DocumentLine)"/>
  </EntityType>
  <EntityContainer Name="ServiceLayer"><EntitySet Name="Orders" EntityType="SAPB1.Document"/></EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

describe.skipIf(!process.env.DATABASE_URL)("mcp", () => {
  let agent: MockAgent;
  let srv: ReturnType<typeof Bun.serve>;
  let endpoint: string;
  beforeAll(async () => {
    agent = startMockAgent();
    agent.metadata.xml = EDMX;
    // requireMcpAuth reads the JWKS over loopback on PORT (mcp.ts): serve the staff app there.
    process.env.PORT = String(40000 + Math.floor(Math.random() * 10000));
    const app = (await import("../index.ts")).default;
    srv = Bun.serve({ port: Number(process.env.PORT), fetch: app.fetch });
    // The MCP host is its own (mcpUrl, mcp.localhost in dev and here): *.localhost is loopback.
    endpoint = Object.assign(new URL(mcpUrl), { port: String(srv.port) }).href;
  });
  afterAll(() => { srv?.stop(true); agent?.stop(); });

  async function world(o: { mcp?: boolean; lic?: Parameters<typeof makeTenant>[0] } = {}) {
    const { tenantId, slug } = await makeTenant(o.lic);
    const u = await makeUser("member", tenantId);
    await db.insert(assistantSettings).values({ tenantId, mcp: o.mcp ?? true });
    await connectTenant(tenantId, agent);
    return { tenantId, slug, u };
  }
  // As the OAuth provider signs an access token: its issuer is the auth base URL (getIssuer).
  const token = async (sub: string, tenant: string, aud = mcpUrl) => (await auth.api.signJWT({
    body: { payload: { sub, azp: "test-client", [TENANT_CLAIM]: tenant, aud, scope: "openid" }, overrideOptions: { jwt: { issuer: (await auth.$context).baseURL } } },
  })).token;
  const post = (bearer: string | null, body: unknown, extra: Record<string, string> = {}) => fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...extra },
    body: JSON.stringify(body),
  });
  const client = (bearer: string, extra: Record<string, string> = {}) =>
    createMCPClient({ transport: { type: "http", url: endpoint, headers: { authorization: `Bearer ${bearer}`, ...extra } } });
  const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const ADMIN_ONLY = new Set<string>([...MODEL_TOOLS, ...MASTERDATA_TOOLS]);

  test("the list is the user's, by their role now: a member's lacks the admin-only tools, an admin's has every one", async () => {
    const w = await world();
    const admin = await makeUser("admin", w.tenantId);
    const names = async (sub: string) => {
      const c = await client(await token(sub, w.tenantId));
      try {
        return (await c.tools()).map((t) => t.name).sort();
      } finally {
        await c.close?.();
      }
    };
    expect(await names(admin.userId)).toEqual([...MCP_TOOL_NAMES].sort());
    const mine = await names(w.u.userId);
    expect(mine).toEqual(MCP_TOOL_NAMES.filter((n) => !ADMIN_ONLY.has(n)).sort());
    expect(mine).toContain("model_guide");
  });

  test("no token or another audience's: 401 with the protected-resource challenge", async () => {
    const res = await post(null, LIST);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    const w = await world();
    expect((await post(await token(w.u.userId, w.tenantId, "https://elsewhere.example"), LIST)).status).toBe(401);
  });

  test("the MCP host is only MCP: no SPA, no /rpc, and a browser Origin is refused", async () => {
    expect((await fetch(new URL("/rpc/me", endpoint), { method: "POST" })).status).toBe(404);
    expect((await fetch(new URL("/login", endpoint))).status).toBe(404);
    expect((await post(null, LIST, { origin: "http://evil.localhost" })).status).toBe(403);
  });

  test("discovery: the protected resource names its authorization server", async () => {
    // The 401 challenge's resource_metadata (RFC 9728 path-inserted), and the bare name.
    const challenge = (await post(null, LIST)).headers.get("www-authenticate") ?? "";
    const pointer = /resource_metadata="([^"]+)"/.exec(challenge)?.[1] ?? "";
    expect(new URL(pointer).pathname).toBe("/.well-known/oauth-protected-resource/mcp");
    expect((await fetch(new URL("/.well-known/oauth-protected-resource", endpoint))).status).toBe(200);
    const res = await fetch(Object.assign(new URL(pointer), { port: String(srv.port) }));
    expect(res.status).toBe(200);
    const doc = await res.json() as { resource: string; authorization_servers: string[] };
    expect(doc.resource).toBe(mcpUrl);
    // Clients send `resource` back as a parsed URL's href; Better Auth matches it exactly.
    expect(new URL(doc.resource).href).toBe(doc.resource);
    expect(doc.authorization_servers.length).toBe(1);
  });

  test("the switch off, or a user no longer staff of the token's workspace: 403 before the handshake", async () => {
    const off = await world({ mcp: false });
    const r1 = await post(await token(off.u.userId, off.tenantId), LIST);
    expect(r1.status).toBe(403);
    expect(await r1.json()).toMatchObject({ error: { data: { code: "MCP_OFF" } } });

    const w = await world();
    const tok = await token(w.u.userId, w.tenantId);
    await db.delete(member).where(eq(member.userId, w.u.userId)); // removed after the token was issued
    expect((await post(tok, LIST)).status).toBe(403);
  });

  test("an inactive workspace's token: 403 NOT_ACTIVE before the handshake", async () => {
    for (const lic of [null, { activeSince: null, configuratorSince: null, portalSince: null }]) {
      const w = await world({ lic });
      const res = await post(await token(w.u.userId, w.tenantId), LIST);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { message: "This workspace is not active. Contact Confire.", data: { code: "NOT_ACTIVE" } } });
    }
  });

  test("a base-only workspace: SAP and home tools, and the instructions say why configuring is not there", async () => {
    const w = await world({ lic: { configuratorSince: null, portalSince: null } });
    const bearer = await token(w.u.userId, w.tenantId);
    const init = await post(bearer, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(init.status).toBe(200);
    expect(await init.text()).toContain("This workspace does not have the Configurator: configured products are not available; quotations of SAP items are. An admin can ask for a demo in Confire.");
    const c = await client(bearer);
    try {
      expect((await c.tools()).map((t) => t.name)).toEqual(BASE_TOOLS);
    } finally {
      await c.close?.();
    }
    // A licensed workspace's server says nothing of it.
    const full = await world();
    const ok = await post(await token(full.u.userId, full.tenantId), { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(await ok.text()).not.toContain("does not have the Configurator");
  });

  test("tools reach the token's workspace only, whatever x-tenant the request sends", async () => {
    const a = await world();
    const b = await world();
    // B has a model, A has none: what configs_models answers says whose workspace the call ran in.
    await db.insert(configModel).values({ tenantId: b.tenantId, name: "Brackets of B", definition: { ...TEST_MODEL, name: "Brackets of B" } });
    // A's token, B's slug in x-tenant: the token decides.
    const c = await client(await token(a.u.userId, a.tenantId), { [TENANT_HEADER]: b.slug });
    try {
      const listed = (await c.tools()).map((t) => t.name).sort();
      expect(listed).toEqual(MCP_TOOL_NAMES.filter((n) => !ADMIN_ONLY.has(n)).sort());
      const out = await c.callTool("configs_models", {}) as { content: { text: string }[]; isError?: boolean };
      expect(out.isError).toBeFalsy();
      expect(out.content[0]!.text).not.toContain("Brackets of B");
    } finally {
      await c.close?.();
    }
  });

  test("each MCP tool call is logged: the token's user, workspace and client, its arguments and answer", async () => {
    const w = await world();
    const c = await client(await token(w.u.userId, w.tenantId));
    try {
      await c.callTool("configs_models", {});
    } finally {
      await c.close?.();
    }
    const rows = await db.select().from(aiAction).where(eq(aiAction.tenantId, w.tenantId));
    expect(rows).toEqual([expect.objectContaining({ source: "mcp", userId: w.u.userId, clientId: "test-client", tool: "configs_models", args: {}, ok: true, threadId: null })]);
  });

  test("the OAuth flow end to end: register, authorize, consent, token — the token names the user's workspace", async () => {
    const w = await world();
    const base = `http://127.0.0.1:${srv.port}/api/auth`;
    const cookie = w.u.cookie;
    const reg = await fetch(`${base}/oauth2/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Test AI", redirect_uris: ["https://client.example/cb"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    });
    expect(reg.status).toBeLessThan(300);
    const { client_id } = await reg.json() as { client_id: string };

    const verifier = crypto.randomUUID() + crypto.randomUUID();
    const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
    const authorize = new URL(`${base}/oauth2/authorize`);
    for (const [k, v] of Object.entries({ response_type: "code", client_id, redirect_uri: "https://client.example/cb", scope: "openid offline_access", state: "s1", code_challenge: challenge, code_challenge_method: "S256", resource: mcpUrl }))
      authorize.searchParams.set(k, v);
    // Signed in, it first asks which account (/oauth/account); "Continue" goes on to the consent page.
    const pickAccount = async () => {
      const at = new URL((await fetch(authorize, { headers: { cookie }, redirect: "manual" })).headers.get("location")!, "http://x");
      expect(at.pathname).toBe("/oauth/account");
      const res = await fetch(`${base}/oauth2/continue`, {
        method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ selected: true, oauth_query: at.search.slice(1) }),
      });
      return new URL(((await res.json()) as { url: string }).url, "http://x");
    };
    const consentAt = await pickAccount();
    expect(consentAt.pathname).toBe("/oauth/consent");
    const query = consentAt.search.slice(1);

    // What the consent page shows: read off the signed query, and the user's workspace.
    const shown = await call(router.sap.oauthConsent, { query }, { context: { headers: new Headers({ cookie }) } });
    expect(shown).toMatchObject({ client: { name: "Test AI" }, workspace: { slug: w.slug } });
    expect(await call(router.sap.oauthConsent, { query: query.replace("state=s1", "state=s2") }, { context: { headers: new Headers({ cookie }) } }).catch((e) => e.code)).toBe("BAD_REQUEST");

    const consent = await fetch(`${base}/oauth2/consent`, {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ accept: true, oauth_query: query }),
    });
    const back = new URL(((await consent.json()) as { url: string }).url);
    expect(back.origin + back.pathname).toBe("https://client.example/cb");
    const tok = await fetch(`${base}/oauth2/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: "https://client.example/cb", client_id, code_verifier: verifier, resource: mcpUrl }),
    });
    const { access_token } = await tok.json() as { access_token: string };
    const claims = JSON.parse(Buffer.from(access_token.split(".")[1]!, "base64url").toString());
    expect(claims).toMatchObject({ sub: w.u.userId, [TENANT_CLAIM]: w.tenantId, azp: client_id });
    expect(claims.aud).toContain(mcpUrl); // with the userinfo endpoint, for the openid scope

    // Reconnecting with the consent stored still stops on the account step (so the user can switch);
    // "Continue" then skips the consent page and goes straight back to the client.
    const again = await pickAccount();
    expect(again.origin + again.pathname).toBe("https://client.example/cb");
    expect(again.searchParams.get("code")).toBeTruthy();

    const c = await client(access_token);
    try {
      expect((await c.tools()).length).toBe(MCP_TOOL_NAMES.length - ADMIN_ONLY.size);
    } finally {
      await c.close?.();
    }
  });

  test("no staff membership (a portal customer, or nobody's staff): no consent, so no token", async () => {
    const base = `http://127.0.0.1:${srv.port}/api/auth`;
    const outsider = await makeUser(); // signed in, staff of no workspace
    const reg = await fetch(`${base}/oauth2/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Test AI", redirect_uris: ["https://client.example/cb"], token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] }),
    });
    const { client_id } = await reg.json() as { client_id: string };
    const authorize = new URL(`${base}/oauth2/authorize`);
    for (const [k, v] of Object.entries({ response_type: "code", client_id, redirect_uri: "https://client.example/cb", scope: "openid", state: "s", code_challenge: "x".repeat(43), code_challenge_method: "S256", resource: mcpUrl }))
      authorize.searchParams.set(k, v);
    const res = await fetch(authorize, { headers: { cookie: outsider.cookie }, redirect: "manual" });
    const to = res.headers.get("location");
    expect(to === null || !new URL(to, "http://x").pathname.startsWith("/oauth/consent")).toBe(true);
    if (to) expect(new URL(to, "http://x").searchParams.get("code")).toBeNull();
  });

  // The approval path, on the tools themselves: what the MCP client's confirmation answers decides.
  describe("SAP writes ask first", () => {
    const order = () => ({
      DocEntry: 5, DocNum: 905, CardCode: "C1", CardName: "ACME", Comments: "old", DocTotal: 10, DocumentStatus: "bost_Open",
      "@odata.etag": 'W/"1"', DocumentLines: [{ LineNum: 0, ItemCode: "A", Quantity: 2, Price: 5 }],
    });
    const tool = (name: string) => mcpTools((c) => (c as { context: { headers: Headers; mcpUserId: string } }).context)
      .find((t) => t.name === name) as AnyServerTool & { execute: (i: unknown, c: unknown) => Promise<any> };
    const asks: string[] = [];
    const run = (w: { slug: string; u: { userId: string } }, answer: "accept" | "decline" | "none" | "pending") => ({
      context: {
        headers: new Headers({ [TENANT_HEADER]: w.slug }),
        mcpUserId: w.u.userId,
        ...(answer === "none" ? {} : {
          requestInput: async (r: { message: string }) => {
            asks.push(r.message);
            if (answer === "decline") throw new Error("The user did not accept the input request.");
            if (answer === "pending") throw new ToolInputRequiredError(r); // spec 2026: the call ends here, and runs again with the answer
            return {};
          },
        }),
      },
    });

    test("b1_write: nothing posts on a decline, even with auto mode on; an accept posts exactly the proposal", async () => {
      agent.store.Orders = [order()];
      const w = await world();
      // Auto mode fully on: over MCP it still asks.
      await db.update(assistantSettings).set({ assistant: true, b1AutoWrite: true }).where(eq(assistantSettings.tenantId, w.tenantId));
      await call(router.views.setState, { key: "assistant:autoWrite", value: true }, { context: { headers: tenantHeaders(w.slug, w.u.cookie) } });
      const write = tool("b1_write");
      const input = { entity: "Orders", key: 5, data: { Comments: "new" } };

      expect(await write.execute(input, run(w, "decline"))).toEqual({ posted: false, note: "Not posted: the user declined." });
      expect(agent.store.Orders![0]!.Comments).toBe("old");
      expect(asks.at(-1)).toContain("Comments: old → new");

      expect(await write.execute(input, run(w, "none"))).toMatchObject({ posted: false });
      expect(agent.store.Orders![0]!.Comments).toBe("old");

      expect(await write.execute(input, run(w, "accept"))).toMatchObject({ written: { entity: "Orders", key: 5 } });
      expect(agent.store.Orders![0]!.Comments).toBe("new");
    });

    test("b1_write of many records: one confirmation listing every record; a decline posts nothing; an accept posts all", async () => {
      agent.store.Orders = [1, 2, 3].map((i) => ({ ...order(), DocEntry: i }));
      const w = await world();
      const many = tool("b1_write");
      const input = { entity: "Orders", writes: [1, 2, 3].map((key) => ({ key, data: { Comments: "new" } })) };
      const before = asks.length;
      expect(await many.execute(input, run(w, "decline"))).toEqual({ posted: false, note: "Not posted: the user declined." });
      expect(asks.length - before).toBe(1);
      expect(asks.at(-1)!.split("\n").filter((l) => l.startsWith("•"))).toHaveLength(3);
      expect(agent.store.Orders!.every((o) => o.Comments === "old")).toBe(true);
      expect(await many.execute(input, run(w, "none"))).toMatchObject({ posted: false });
      expect(await many.execute(input, run(w, "accept"))).toMatchObject({ written: { entity: "Orders", count: 3 }, failed: [] });
      expect(agent.store.Orders!.every((o) => o.Comments === "new")).toBe(true);
    });

    test("b1_write of many records on spec 2026: the accept posts what the first run showed, not what a re-run finds", async () => {
      agent.store.Orders = [1, 2].map((i) => ({ ...order(), DocEntry: i, CardName: `N${i}` }));
      const w = await world();
      const many = tool("b1_write");
      const input = { entity: "Orders", where: [{ field: "CardCode", op: "eq", value: "C1" }], set: { Comments: { from: "CardName" } } };
      await expect(many.execute(input, run(w, "pending"))).rejects.toBeInstanceOf(ToolInputRequiredError);
      expect(asks.at(-1)).toContain("• 1 · Comments: old → N1");
      // While the user reads it: a new record matches, and a source value changes.
      agent.store.Orders!.push({ ...order(), DocEntry: 3, CardName: "N3" });
      agent.store.Orders![0]!.CardName = "changed";
      expect(await many.execute(input, run(w, "accept"))).toMatchObject({ written: { entity: "Orders", count: 2 }, failed: [] });
      expect(agent.store.Orders!.map((o) => o.Comments)).toEqual(["N1", "N2", "old"]);
    });

    test("an MCP confirmation asks with an empty form, and an accept without content posts", async () => {
      agent.store.Orders = [order()];
      const w = await world();
      const bearer = await token(w.u.userId, w.tenantId);
      // Spec 2026 over the wire: no handshake, each request carries the envelope, the answer comes on a second call.
      const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } };
      const params = { name: "b1_write", arguments: { entity: "Orders", key: 5, data: { Comments: "new" } }, _meta };
      const callTool = async (extra: object = {}) => {
        const res = await post(bearer, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { ...params, ...extra } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "b1_write" });
        const text = await res.text();
        const body = res.headers.get("content-type")?.includes("text/event-stream")
          ? text.split("\n").filter((l) => l.startsWith("data:")).at(-1)!.slice(5) : text;
        const { result } = JSON.parse(body) as { result?: any };
        if (!result) throw new Error(`${res.status} ${body}`);
        return result;
      };
      const asked = await callTool();
      expect(asked.resultType).toBe("input_required");
      expect(asked.inputRequests.input.params.requestedSchema).toEqual({ type: "object", properties: {} });
      expect(agent.store.Orders![0]!.Comments).toBe("old");

      const result = await callTool({ inputResponses: { input: { action: "accept" } }, ...(asked.requestState ? { requestState: asked.requestState } : {}) });
      expect(result.structuredContent ?? JSON.parse(result.content[0].text)).toMatchObject({ written: { entity: "Orders" } });
      expect(agent.store.Orders![0]!.Comments).toBe("new");
    });

    /** A model a builder would save, created by an admin of the workspace, who then works over MCP. */
    async function stored(w: { tenantId: string; slug: string }) {
      const u = await makeUser("admin", w.tenantId);
      const definition = { ...starterModel("Cable"), pricing: { margin: 20, quoteItemCode: "CFG", priceList: 1 } };
      const m = await call(router.models.create, { definition }, { context: { headers: tenantHeaders(w.slug, u.cookie) } });
      return { admin: { slug: w.slug, u }, modelId: m.id };
    }
    const versions = (modelId: string) => db.select().from(configModelVersion).where(eq(configModelVersion.modelId, modelId));

    test("the model tools are an admin's: a member's model_get is refused", async () => {
      const w = await world();
      const { modelId } = await stored(w);
      await expect(tool("model_get").execute({ modelId }, run(w, "none"))).rejects.toThrow();
    });

    test("model_edit: a model with problems is refused before asking; a decline saves nothing; an accept saves a version", async () => {
      const w = await world();
      const { admin, modelId } = await stored(w);
      const edit = tool("model_edit");
      const n = asks.length;
      const bad = {
        parameters: { upsert: [{ key: "x", label: "X", type: "number", ui: "input", defaultExpr: "nope +" }] },
        structure: { sections: [{ key: "main", title: "General", groups: [{ key: "group", title: "", params: ["x", "items"] }] }] },
      };
      await expect(edit.execute({ modelId, patch: bad }, run(admin, "accept"))).rejects.toThrow(/Not saved.*parameters\[/);
      expect(asks.length).toBe(n);

      expect(await edit.execute({ modelId, patch: { name: "Cable 2" } }, run(admin, "decline"))).toEqual({ saved: false, note: "Not saved: the admin declined." });
      expect(asks.at(-1)).toContain("name: Cable → Cable 2");
      expect(await edit.execute({ modelId, patch: { name: "Cable 2" } }, run(admin, "none"))).toMatchObject({ saved: false });
      expect(await versions(modelId)).toHaveLength(1);

      expect(await edit.execute({ modelId, patch: { name: "Cable 2" } }, run(admin, "accept"))).toEqual({ saved: true, modelId, version: 2 });
      const [row] = await db.select().from(configModel).where(eq(configModel.id, modelId));
      expect(row!.name).toBe("Cable 2");
    });

    test('model_edit on "new", accepted: the model is created', async () => {
      const w = await world();
      const { admin } = await stored(w);
      const r = await tool("model_edit").execute({ modelId: "new", patch: { name: "Shelf", pricing: { margin: 25, quoteItemCode: "SHELF", priceList: 1 } } }, run(admin, "accept"));
      expect(r).toMatchObject({ saved: true, version: 1 });
      expect(asks.at(-1)).toContain("Create the model “Shelf”?");
      const [row] = await db.select().from(configModel).where(eq(configModel.id, r.modelId));
      expect(row!.name).toBe("Shelf");
    });

    test("model_restore, accepted: a new version naming the one restored; already the model, nothing is asked", async () => {
      const w = await world();
      const { admin, modelId } = await stored(w);
      await tool("model_edit").execute({ modelId, patch: { name: "Cable 2" } }, run(admin, "accept"));
      const restore = tool("model_restore");
      expect(await restore.execute({ modelId, version: 1 }, run(admin, "accept"))).toEqual({ saved: true, modelId, version: 3, restoredFrom: 1 });
      expect(asks.at(-1)).toContain("Cable 2 → Cable");
      const v3 = (await versions(modelId)).find((v) => v.version === 3)!;
      expect(v3.detail).toEqual({ restoredFrom: 1 });
      expect(v3.definition.name).toBe("Cable");
      const n = asks.length;
      expect(await restore.execute({ modelId, version: 1 }, run(admin, "accept"))).toMatchObject({ saved: false });
      expect(asks.length).toBe(n);
    });

    test("masterdata_propose: a decline stores nothing; an accept stores a query with the columns SAP answered", async () => {
      agent.store.Items = [{ ItemCode: "A1", ItemName: "Alpha", "@odata.etag": 'W/"a"' }];
      const w = await world();
      const { admin } = await stored(w);
      const propose = tool("masterdata_propose");
      const masterdata = {
        name: "Things", kind: "query",
        query: { target: "b1", query: { entitySet: "Items", orderby: "ItemCode" }, columns: [], labels: { ItemName: "Name", Gone: "x" }, hidden: ["Gone"] },
      };
      const mine = () => db.select().from(configMasterdata).where(eq(configMasterdata.tenantId, w.tenantId));
      expect(await propose.execute({ masterdata }, run(admin, "decline"))).toEqual({ saved: false, note: "Not saved: the admin declined." });
      expect(asks.at(-1)).toContain("Create the masterdata “Things”?");
      expect(await mine()).toHaveLength(0);
      const r = await propose.execute({ masterdata }, run(admin, "accept"));
      expect(r).toMatchObject({ saved: true });
      const [row] = await mine();
      expect(row!.id).toBe(r.id);
      expect(row!.query).toEqual({ target: "b1", query: { entitySet: "Items", orderby: "ItemCode" }, columns: ["ItemCode", "ItemName"], labels: { ItemName: "Name" } });
    });

    test("beas_schema and beas_read: Beas' sets, their fields, and its rows (trimmed), read-only", async () => {
      agent.health.beas = true;
      agent.metadata.beas = EDMX.replace("SAPB1", "BEAS").replaceAll("SAPB1.", "BEAS.").replace('EntitySet Name="Orders"', 'EntitySet Name="WorkOrders"');
      try {
        const w = await world();
        const beas = tool("beas_schema");
        expect(await beas.execute({ query: "work" }, run(w, "none"))).toEqual({ entities: [{ name: "WorkOrders" }], total: 1 });
        expect(await beas.execute({ query: "nothing" }, run(w, "none"))).toEqual({ entities: [], total: 0 });
        const s = await beas.execute({ entity: "WorkOrders" }, run(w, "none"));
        expect(s).toMatchObject({ entity: "WorkOrders", keys: ["DocEntry"], collections: [{ name: "DocumentLines", fields: 4 }] });
        expect(s.fields.map((f: { name: string }) => f.name)).toContain("CardCode");
        expect(await beas.execute({ entity: "WorkOrders", collection: "DocumentLines" }, run(w, "none"))).toMatchObject({ collection: "DocumentLines", fields: [{ name: "LineNum" }, { name: "ItemCode" }, { name: "Quantity" }, { name: "Price" }] });
        await expect(beas.execute({ entity: "Orders" }, run(w, "none"))).rejects.toThrow();

        agent.store["beas:WorkOrders"] = [{ DocEntry: 7, CardCode: "C1   ", Comments: "x" }];
        const read = tool("beas_read");
        expect(await read.execute({ entity: "WorkOrders", query: { select: ["CardCode"] } }, run(w, "none")))
          .toMatchObject({ columns: ["DocEntry", "CardCode", "Comments"], rows: [[7, "C1", "x"]], keys: ["DocEntry"], total: 1 });
        expect(agent.calls.at(-1)!.body.query).toMatchObject({ top: 20, skip: 0, orderby: "DocEntry desc", inlineCount: true });
        await expect(read.execute({ entity: "WorkOrders", query: { filter: [{ field: "Nope", op: "eq", value: 1 }] } }, run(w, "none"))).rejects.toThrow(/Nope/);
        delete agent.store["beas:WorkOrders"];
      } finally {
        agent.health.beas = false;
        agent.metadata.beas = "";
      }
    });

    test("configs_create over MCP makes a configuration with no quotation yet", async () => {
      const w = await world();
      const [m] = await db.insert(configModel).values({ tenantId: w.tenantId, name: "M", definition: TEST_MODEL }).returning({ id: configModel.id });
      const created = await tool("configs_create").execute({ modelId: m!.id }, run(w, "none")) as { configId: string };
      const [c] = await db.select().from(configuration).where(eq(configuration.id, created.configId));
      expect(c).toMatchObject({ quotationId: null, modelId: m!.id });
    });

    test("post_quotation: nothing posts on a decline; an accept posts what was shown, once", async () => {
      const w = await world();
      await seedCache(w.tenantId, "schema", "Quotations", { name: "Quotations", entityType: "Document", table: "OQUT", label: "Sales Quotations", entityClass: "document", keys: ["DocEntry"], fields: [{ name: "DocEntry", kind: "number", edmType: "Edm.Int32" }] } as never);
      const args = { header: { CardCode: "C1" }, lines: [{ ItemCode: "BI-120", ItemDescription: "Bisagra", Quantity: 200 }] };
      const post = tool("post_quotation");
      const posts = () => agent.calls.filter((c) => c.route === "/create" && c.body.entitySet === "Quotations").length;
      const before = posts();
      expect(await post.execute(args, run(w, "decline"))).toEqual({ posted: false, note: "Not posted: the user declined." });
      expect(asks.at(-1)).toContain("BI-120 Bisagra × 200");
      expect(await post.execute({ ...args, header: {} }, run(w, "none"))).toMatchObject({ posted: false });
      expect(posts()).toBe(before);
      // Spec 2026: the first run ends at the question; the answer's run posts what it showed.
      await expect(post.execute(args, run(w, "pending"))).rejects.toBeInstanceOf(ToolInputRequiredError);
      const first = await post.execute(args, run(w, "accept")) as { docEntry: number };
      expect(first.docEntry).toBeGreaterThan(0);
      expect(posts()).toBe(before + 1);
    });
  });
});
