# Platform admin panel (phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `admin.<DOMAIN>` — a panel for Confire's operators to see every workspace (who is online, AI spend), manage any user account and impersonate one, reachable only from a Google Workspace sign-in.

**Architecture:** Better Auth's `admin` plugin with a platform role `operator` (from `ADMIN_EMAILS`), gated in one function (`operatorDenial`, `auth.ts`) used by the oRPC `operatorProcedure` and by a Better Auth before-hook over the plugin's own endpoints. A third SPA, `apps/admin`, served by a second listener (3002) of the staff process, which mounts the admin router only there. Presence is a `session.lastSeenAt` stamped by the bell's 30 s poll.

**Tech Stack:** Bun, Better Auth 1.7.15 (`admin` plugin), oRPC 2.0.0-beta.45, Drizzle/Postgres, React + Vite + TanStack Router/Query + UI5 Web Components React.

**Spec:** `docs/superpowers/specs/2026-11-16-admin-panel-design.md` — phase 1 only (§5.1–5.3, §5.6's phase-1 items). Nothing marked **(phase 2)** is built here: no billing profile, invoices, TicketBAI, `facturacion` reservation, mail attachments, Unpaid column.

## Global Constraints

- Bun only. After any `package.json` change run `bun install`. Workspace packages are listed as **direct** dependencies.
- `better-auth` stays exactly `1.7.15`; every `@orpc/*` exactly `2.0.0-beta.45` in any new `package.json`.
- Imports carry explicit `.ts`/`.tsx` extensions; types via `import type` (`verbatimModuleSyntax`).
- Env read with `||`, never `??` — compose passes an unset variable as `""`.
- `ADMIN_EMAILS` (server env, comma-separated) is the only way to become an operator. No email or user id in code.
- The platform role is `user.role = "operator"`; "admin" stays the workspace role (`member.role`).
- Online = `lastSeenAt` within **2 minutes**; a session is stamped at most **once a minute**.
- Admin listener **3002**; admin SPA dev server **5190**; production host `admin.<DOMAIN>`.
- Timestamps are the JS clock's. Compare `session.lastSeenAt`/`expiresAt` through drizzle operators on the column (`gt(session.lastSeenAt, date)`), never a raw `Date` inside `` sql`…` `` (the column's encoder would be skipped).
- A schema change ships as a migration: `bun run auth:generate` → `bun run db:push` → `bun run db:generate`, the SQL committed.
- Tests never reach a real service (`scripts/test-preload.ts`). They need Postgres up (`docker compose up -d db` — the user starts it if the Docker socket is denied).
- The admin SPA is English only, hard-coded strings; the impersonation strip in the staff app and portal goes through the `@confire/ui` bundle in en/es/eu.
- Type-check per project: `bunx tsc -p <project>/tsconfig.json --noEmit` for `apps/server`, `apps/app`, `apps/portal`, `apps/admin`, `packages/ui`.
- Mark deliberate shortcuts with `// ponytail:` naming the ceiling and the upgrade path.
- Some server tests fail on `main` already (memory). Record the failing set in Task 1 and compare against it — the gate is "no new failures".

## Review Focus

1. **An operator's password session calling `/api/auth/admin/*` directly** (from `app.<DOMAIN>`, curl) → 403. Pinned in Task 3.
2. **Role escalation through `/admin/update-user` `data.role` or `/admin/create-user` `role`** by a valid operator → 403. Pinned in Task 3.
3. **`ADMIN_EMAILS` with stray spaces, upper case, a trailing comma, or naming an unverified account** → only verified, case-insensitively matching users become operators. Pinned in Task 3.
4. **An impersonation session** → refused by the panel and the plugin endpoints, yet `stop-impersonating` works. Pinned in Task 3.
5. **An expired session stamped seconds ago, a client seen 3 minutes ago, a workspace with no members or no AI rows** → online/staff/clients/AI counted right, zeros not nulls. Pinned in Task 5.

---

### Task 1: The admin origin in both host rules

**Files:**
- Modify: `apps/server/src/tenant.ts` (beside `portalUrl`)
- Modify: `apps/server/src/auth.ts` (`trustedOrigins`)
- Modify: `packages/ui/src/host.ts` (`origins`, `siteUrl`, `safeRedirect`)
- Test: `packages/ui/src/host.test.ts`

**Interfaces:**
- Produces: `adminUrl: string` (`tenant.ts`) = `https://admin.<domain>`, dev `http://localhost:5190`.
- Produces: `origins(loc?): { auth: string; portal: string; admin: string }` (`host.ts`); `safeRedirect` accepts all three.

- [ ] **Step 0: Branch and baseline**

```bash
git checkout -b admin-panel
bun test apps/server 2>&1 | grep -E "^\(fail\)" | sort > /tmp/server-fail-baseline.txt; wc -l /tmp/server-fail-baseline.txt
```

- [ ] **Step 1: Write the failing tests** — update the two existing `origins` expectations in `host.test.ts` to include `admin`, and add:

```ts
test("origins: admin.<domain> knows all three; dev's admin is :5190", () => {
  expect(origins({ protocol: "https:", hostname: "admin.confire.ai" })).toEqual({
    auth: "https://app.confire.ai", portal: "https://portal.confire.ai", admin: "https://admin.confire.ai",
  });
  expect(origins({ protocol: "http:", hostname: "localhost" }).admin).toBe("http://localhost:5190");
});

test("safeRedirect accepts the admin origin, never a look-alike", () => {
  expect(safeRedirect("http://localhost:5190/workspaces/x", { protocol: "http:", hostname: "localhost" })).toBe("http://localhost:5190/workspaces/x");
  const prod = { protocol: "https:", hostname: "app.confire.ai" };
  expect(safeRedirect("https://admin.confire.ai/", prod)).toBe("https://admin.confire.ai/");
  expect(safeRedirect("https://admin.confire.ai.evil.com/", prod)).toBeNull();
});
```

- [ ] **Step 2: Run, expect FAIL** — `bun test packages/ui/src/host.test.ts` (no `admin` key).

- [ ] **Step 3: Implement.** `host.ts`: the host regex becomes `^(?:app|portal|admin)\.(.+)$` in both `origins` and `siteUrl`; dev admin is `${hostname}:5190`; update the comments that say "two origins". `tenant.ts`: export `adminUrl` with a doc comment like `portalUrl`'s. `auth.ts`: `trustedOrigins: [portalUrl, adminUrl]` and extend its comment (the admin SPA calls `/api/auth/admin/*` and signs out on its own origin).

- [ ] **Step 4: Run, expect PASS** — `bun test packages/ui/src/host.test.ts`; `bun apps/server/src/tenant.ts` prints `tenant.ts ok`.

- [ ] **Step 5: Commit** — `git commit -am "feat(admin): the admin origin in the host rules"`.

---

### Task 2: Better Auth's admin plugin, the session fields, the migration

**Files:**
- Modify: `apps/server/src/auth.ts`
- Regenerate: `packages/db/src/schema/auth.ts`; new `packages/db/drizzle/NNNN_*.sql`
- Create: `apps/server/test/operator.test.ts`

**Interfaces:**
- Produces: `OPERATOR = "operator"` (`auth.ts`).
- Produces: `signInProviderOf(ctx: { path?: string; params?: Record<string, string | undefined>; body?: unknown } | null | undefined): string | null` (`auth.ts`).
- Produces (schema): `user.role`, `user.banned`, `user.banReason`, `user.banExpires`; `session.impersonatedBy`, `session.lastSeenAt` (date), `session.signInProvider` (string).

- [ ] **Step 1: Write the failing tests** in `operator.test.ts`:

```ts
test("signInProviderOf: a social callback or an ID-token sign-in names its provider; nothing else does", () => {
  expect(signInProviderOf({ path: "/callback/google", params: { id: "google" } })).toBe("google");
  expect(signInProviderOf({ path: "/callback/:id", params: { id: "microsoft" } })).toBe("microsoft"); // auth.api form
  expect(signInProviderOf({ path: "/sign-in/social", body: { provider: "google", idToken: { token: "x" } } })).toBe("google");
  expect(signInProviderOf({ path: "/sign-in/social", body: { provider: "google" } })).toBeNull(); // the redirect leg makes no session
  expect(signInProviderOf({ path: "/sign-in/email" })).toBeNull();
  expect(signInProviderOf({ path: "/admin/impersonate-user" })).toBeNull();
  expect(signInProviderOf({ path: "/verify-email" })).toBeNull(); // autoSignInAfterVerification
  expect(signInProviderOf(null)).toBeNull();
});

test("a password sign-in stores no provider; the plugin's columns exist with their defaults", async () => {
  const { userId } = await makeUser();
  const [s] = await db.select().from(session).where(eq(session.userId, userId));
  expect(s).toMatchObject({ signInProvider: null, lastSeenAt: null, impersonatedBy: null });
  const [u] = await db.select().from(user).where(eq(user.id, userId));
  expect(u).toMatchObject({ role: "user", banned: false });
});
```

- [ ] **Step 2: Run, expect FAIL** — `bun test apps/server/test/operator.test.ts`.

- [ ] **Step 3: Implement in `auth.ts`.**
  - `admin()` from `better-auth/plugins/admin`; from `better-auth/plugins/admin/access` take `defaultStatements`, `adminAc`, `userAc` (alias them — the organization's `defaultStatements`/`adminAc` are already imported). `createAccessControl(<platform statements>)`; roles `{ user: userAc, operator: <ac>.newRole({ user: adminAc.statements.user without "set-role", session: adminAc.statements.session }) }`; `adminRoles: [OPERATOR]`. Comment why `set-role` is missing (spec §5.2: it gates `/admin/set-role`, `update-user`'s `data.role` and `create-user`'s `role` alike).
  - `session.additionalFields`: `lastSeenAt: { type: "date", required: false, input: false }`, `signInProvider: { type: "string", required: false, input: false }`.
  - `databaseHooks.session.create.before: async (s, ctx) => ({ data: { ...s, signInProvider: signInProviderOf(ctx) } })`.
  - `signInProviderOf`: `path` starting `/callback/` → `params.id`; `path === "/sign-in/social"` with a `body.idToken` → `body.provider`; else `null`. Over HTTP `ctx.path` is the concrete path, through `auth.api` the pattern — hence `startsWith`.

- [ ] **Step 4: Regenerate the schema and write the migration**

```bash
bun run auth:generate && git diff --stat packages/db/src/schema/auth.ts
bun run db:push
bun run db:generate
```
Expected: the diff only adds the seven columns above; the new migration SQL is `ALTER TABLE … ADD COLUMN` for exactly those (nothing dropped or renamed). If `auth:generate` reorders or drops anything else, stop and fix the config, not the file.

- [ ] **Step 5: Run, expect PASS** — `bun test apps/server/test/operator.test.ts`; `bunx tsc -p apps/server/tsconfig.json --noEmit`.

- [ ] **Step 6: Commit** — `git add -A apps/server/src/auth.ts packages/db apps/server/test/operator.test.ts && git commit -m "feat(admin): Better Auth's admin plugin and the session's sign-in provider"`.

---

### Task 3: The operator gate

**Files:**
- Modify: `apps/server/src/auth.ts`
- Modify: `apps/server/test/harness.ts`
- Test: `apps/server/test/operator.test.ts`

**Interfaces:**
- Consumes: `OPERATOR`, the session/user fields (Task 2).
- Produces (`auth.ts`):
  - `adminEmails(raw: string | undefined = process.env.ADMIN_EMAILS): string[]` — trimmed, lower-cased, empties dropped.
  - `syncOperators(emails: string[]): Promise<void>` — one transaction: role `operator` on verified users whose `lower(email)` is listed; every other operator back to `"user"`.
  - `isWorkspaceSignIn(userId: string, email: string): Promise<boolean>` — a stored Google ID token with `isWorkAccount("google", …)`, its `email` equal (case-insensitive) and `hd` equal to `email`'s domain.
  - `type OperatorDenial = "unauthorized" | "forbidden" | "google"`.
  - `operatorDenial(data: { session: { impersonatedBy?: string | null; signInProvider?: string | null }; user: { id: string; email: string; role?: string | null; banned?: boolean | null } } | null): Promise<OperatorDenial | null>` — no data → `unauthorized`; not `operator`, banned or impersonating → `forbidden`; `signInProvider !== "google"` or not `isWorkspaceSignIn` → `google`; else `null`.
- Produces (`harness.ts`):
  - `fakeIdToken(claims: Record<string, unknown>): string` — `e30.<base64url(JSON)>.x`.
  - `makeOperator(): Promise<{ userId: string; email: string; cookie: string }>` — `makeUser()`, role `operator`, a `google` account row whose `idToken` is `fakeIdToken({ email, email_verified: true, hd: "test.local" })`, the session's `signInProvider = "google"`.
  - `impersonate(operatorCookie: string, userId: string): Promise<string>` — POSTs `/api/auth/admin/impersonate-user` through `auth.handler` (origin `authUrl`), returns the response's Set-Cookie `name=value` pairs joined (last non-empty per name: `session_token` and `admin_session`).

- [ ] **Step 1: Write the failing tests** (append to `operator.test.ts`; `roleOf(userId)` reads `user.role`; `setIdToken(userId, claims)` sets that user's `google` account `idToken` to `fakeIdToken(claims)`; `gate(cookie?)` = `operatorDenial(await auth.api.getSession({ headers, query: { disableCookieCache: true } }))`; `get`/`post` call `auth.handler` on `${authUrl}/api/auth<path>` with the cookie, POSTs with `origin: authUrl` and a JSON body):

```ts
// syncOperators demotes every operator in the database — the dev server's startup sync restores yours.
test("syncOperators: verified listed addresses only, case-insensitive; everyone else stops being one", async () => {
  const a = await makeUser(), b = await makeUser(), c = await makeUser();
  await db.update(user).set({ emailVerified: false }).where(eq(user.id, c.userId));
  await syncOperators(adminEmails(` ${a.email.toUpperCase()} , ${c.email},`));
  expect(await roleOf(a.userId)).toBe("operator");
  expect(await roleOf(c.userId)).toBe("user");
  await syncOperators([b.email]);
  expect([await roleOf(a.userId), await roleOf(b.userId)]).toEqual(["user", "operator"]);
  await syncOperators([]);
  expect(await roleOf(b.userId)).toBe("user");
});

test("operatorDenial: a Google Workspace session on the operator's own domain, nothing less", async () => {
  expect(await gate()).toBe("unauthorized");
  const pw = await makeUser();
  await db.update(user).set({ role: OPERATOR }).where(eq(user.id, pw.userId));
  expect(await gate(pw.cookie)).toBe("google");                      // a password session
  const op = await makeOperator();
  expect(await gate(op.cookie)).toBeNull();
  await setIdToken(op.userId, { email: op.email, email_verified: true, hd: "other.com" });
  expect(await gate(op.cookie)).toBe("google");                      // another Workspace
  await setIdToken(op.userId, { email: op.email, email_verified: true });
  expect(await gate(op.cookie)).toBe("google");                      // a personal Google account
  await setIdToken(op.userId, { email: op.email, email_verified: true, hd: "test.local" });
  await db.update(user).set({ banned: true }).where(eq(user.id, op.userId));
  expect(await gate(op.cookie)).toBe("forbidden");
  await db.update(user).set({ banned: false, role: "user" }).where(eq(user.id, op.userId));
  expect(await gate(op.cookie)).toBe("forbidden");                   // not an operator
});

test("the plugin's endpoints pass the same gate; no role through any back door", async () => {
  const pw = await makeUser();
  await db.update(user).set({ role: OPERATOR }).where(eq(user.id, pw.userId));
  expect((await get("/admin/list-users", pw.cookie)).status).toBe(403);
  const op = await makeOperator();
  expect((await get("/admin/list-users", op.cookie)).status).toBe(200);
  const target = await makeUser();
  expect((await post("/admin/update-user", op.cookie, { userId: target.userId, data: { role: OPERATOR } })).status).toBe(403);
  expect((await post("/admin/set-role", op.cookie, { userId: target.userId, role: OPERATOR })).status).toBe(403);
  expect((await post("/admin/create-user", op.cookie, { email: `n${Date.now()}@test.local`, password: "test1234", name: "n", role: OPERATOR })).status).toBe(403);
  expect(await roleOf(target.userId)).toBe("user");
});

test("an impersonation session opens nothing of the operator's, and can stop", async () => {
  const op = await makeOperator();
  const target = await makeUser();
  const as = await impersonate(op.cookie, target.userId);
  expect(await gate(as)).toBe("forbidden");
  expect((await get("/admin/list-users", as)).status).toBe(403);
  expect((await post("/admin/stop-impersonating", as, {})).status).toBe(200);
});
```

- [ ] **Step 2: Run, expect FAIL** — `bun test apps/server/test/operator.test.ts`.

- [ ] **Step 3: Implement.**
  - Factor `hasWorkAccount`'s token reading into `idTokenClaims(userId): Promise<{ providerId: string; claims: Record<string, unknown> }[]>` (unparsable tokens dropped); `hasWorkAccount` keeps its behaviour on top of it; `isWorkspaceSignIn` uses it too.
  - `hooks.before`: `createAuthMiddleware` (`better-auth/api`) — for `ctx.path` starting `/admin/` except `/admin/stop-impersonating`, `operatorDenial(await getSessionFromCtx(ctx))`; a denial throws `APIError` `UNAUTHORIZED`/`FORBIDDEN` with an English message (`google` → "Sign in with Google Workspace to use the admin panel."). Comment why (spec §5.2).
  - `syncOperators`: `inArray(sql\`lower(${user.email})\`, emails)` and `emailVerified` for the promote condition; demote is `role = operator AND NOT(promote condition)`.

- [ ] **Step 4: Run, expect PASS** — `bun test apps/server/test/operator.test.ts`; `bunx tsc -p apps/server/tsconfig.json --noEmit`.

- [ ] **Step 5: Commit** — `git commit -am "feat(admin): the operator gate over the panel and the plugin's endpoints"` (add `harness.ts` if untracked changes).

---

### Task 4: Presence — the bell's poll stamps the session

**Files:**
- Modify: `apps/server/src/auth.ts` (beside `rememberActiveOrganization`)
- Modify: `apps/server/src/orpc/base.ts` (`requireUser`)
- Modify: `apps/server/src/orpc/routers/notifications.ts`, `apps/server/src/portal/orpc/notifications.ts`
- Create: `apps/server/test/presence.test.ts`

**Interfaces:**
- Produces: `SEEN_EVERY_MS = 60_000`; `markSeen(sessionId: string): Promise<void>` — sets `lastSeenAt = new Date()` only where it is null or older than `SEEN_EVERY_MS`.
- Produces: `userProcedure` context gains `sessionId: string | undefined` (undefined for an MCP call).

- [ ] **Step 1: Write the failing tests** (`seenOf(userId)` reads that user's session `lastSeenAt`):

```ts
test("the staff bell's poll stamps the session, at most once a minute", async () => {
  const { tenantId, slug } = await makeTenant();
  const u = await makeUser("member", tenantId);
  const poll = () => call(notificationsRouter.unreadCount, undefined, { context: { headers: tenantHeaders(slug, u.cookie) } });
  await poll();
  const first = await seenOf(u.userId);
  expect(first).not.toBeNull();
  await poll();
  expect(await seenOf(u.userId)).toEqual(first);
  await db.update(session).set({ lastSeenAt: new Date(Date.now() - 61_000) }).where(eq(session.userId, u.userId));
  await poll();
  expect(Date.now() - (await seenOf(u.userId))!.getTime()).toBeLessThan(5_000);
});

test("the portal bell's poll stamps it too", async () => {
  const { tenantId, slug } = await makeTenant();
  const p = await makePortalUser();
  await makePortalSeat(tenantId, p.userId, "viewer");
  await call(portalNotificationsRouter.unreadCount, undefined, { context: { headers: tenantHeaders(slug, p.cookie) } });
  expect(await seenOf(p.userId)).not.toBeNull();
});
```

- [ ] **Step 2: Run, expect FAIL** — `bun test apps/server/test/presence.test.ts`.

- [ ] **Step 3: Implement.** `requireUser` passes `sessionId: data.session.id` (cookie path) / `undefined` (MCP path). Both `unreadCount` handlers `await markSeen(...)` before answering (staff: only when `context.sessionId`; portal: `context.session.id`). Comment in `markSeen`: why a heartbeat (Better Auth moves `updatedAt` at most once a day).

- [ ] **Step 4: Run, expect PASS** — `bun test apps/server/test/presence.test.ts apps/server/test/mcp.test.ts`.

- [ ] **Step 5: Commit** — `git commit -am "feat(admin): sessions remember when they were last seen"`.

---

### Task 5: Monitoring queries and the admin router

**Files:**
- Create: `apps/server/src/admin/monitor.ts`, `apps/server/src/admin/orpc/base.ts`, `apps/server/src/admin/orpc/router.ts`
- Modify: `apps/server/package.json` (`exports`)
- Create: `apps/server/test/admin-monitor.test.ts`

**Interfaces:**
- Consumes: `operatorDenial` (Task 3), `markSeen`'s column (Task 4), `usageReport`, `MONTHLY_LIMIT_USD` (`assistant/usage.ts`), `EXTERNAL_ROLES` (`@confire/db`).
- Produces (`monitor.ts`):
  - `ONLINE_MS = 120_000`
  - `type WorkspaceRow = { id: string; name: string; slug: string; createdAt: Date; staff: number; clients: number; online: number; aiCost: number }`
  - `listWorkspaces(): Promise<{ limit: number; rows: WorkspaceRow[] }>` — every organization by name; `online` = distinct members with an unexpired session seen within `ONLINE_MS`; `aiCost` = this month's `ai_usage.cost` (month as `usage.ts` counts it); `limit` = `MONTHLY_LIMIT_USD`.
  - `type WorkspaceDetail = { workspace: { id: string; name: string; slug: string; createdAt: Date }; members: { userId: string; name: string; email: string; role: string; external: boolean; banned: boolean }[]; sessions: { id: string; userId: string; userAgent: string | null; ipAddress: string | null; createdAt: Date; lastSeenAt: Date | null; online: boolean; impersonated: boolean; activeHere: boolean }[] }`
  - `workspaceDetail(id: string): Promise<WorkspaceDetail | null>` — sessions are the members' unexpired ones, latest seen first (never seen last); `activeHere` = `activeOrganizationId === id`. **No token in the answer.**
  - `revokeSession(id: string): Promise<boolean>` — deletes the row; false when none.
- Produces (`orpc/base.ts`): `adminBase = os.$context<{ headers: Headers }>()`; `operatorProcedure` — reads the session live (`disableCookieCache: true`), `unauthorized` → `ORPCError("UNAUTHORIZED")`, other denials → `ORPCError("FORBIDDEN", { message })`, context `{ user, session }`.
- Produces (`orpc/router.ts`): `adminRouter = { me, workspaces: { list, get, usage }, sessions: { revoke } }`, `type AdminRouter`.
  - `me` (on `adminBase`): no session → `UNAUTHORIZED`; else `{ user: { id, name, email, image } | null, denial: "forbidden" | "google" | null }` (user null when denied).
  - `workspaces.get({ id })` → `NOT_FOUND` when null; `workspaces.usage({ id })` → `usageReport(id)`; `sessions.revoke({ id })` → `{ revoked: boolean }`.
- Produces: `@confire/server/admin-router` → `./src/admin/orpc/router.ts`.

- [ ] **Step 1: Write the failing tests** (`aiRow` and `lastMonth` as the `row` and `lastMonth` fixtures in `assistant-usage.test.ts`; `codeOf = (p) => p.then(() => "OK", (e) => e.code)`; `ctx(cookie?)` = `{ context: { headers: new Headers(cookie ? { cookie } : {}) } }`):

```ts
test("listWorkspaces: staff, clients, online now and this month's AI spend; zeros for an empty workspace", async () => {
  const { tenantId } = await makeTenant();
  const empty = await makeTenant();
  const staff = await makeUser("admin", tenantId);
  const stale = await makeUser("member", tenantId);
  const client = await makePortalUser();
  await makePortalSeat(tenantId, client.userId, "buyer");
  await db.update(session).set({ lastSeenAt: new Date() }).where(eq(session.userId, staff.userId));
  await db.update(session).set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() - 1000) }).where(eq(session.userId, stale.userId));
  await db.update(session).set({ lastSeenAt: new Date(Date.now() - 3 * 60_000) }).where(eq(session.userId, client.userId));
  await db.insert(aiUsage).values([
    { ...aiRow, tenantId, userId: staff.userId, cost: "1.25" },
    { ...aiRow, tenantId, userId: staff.userId, cost: "9", at: lastMonth },
  ]);
  const { limit, rows } = await listWorkspaces();
  expect(limit).toBe(MONTHLY_LIMIT_USD);
  expect(rows.find((r) => r.id === tenantId)).toMatchObject({ staff: 2, clients: 1, online: 1, aiCost: 1.25 });
  expect(rows.find((r) => r.id === empty.tenantId)).toMatchObject({ staff: 0, clients: 0, online: 0, aiCost: 0 });
});

test("workspaceDetail: members as staff or client, their live sessions, no tokens", async () => {
  const { tenantId } = await makeTenant();
  const staff = await makeUser("admin", tenantId);
  const client = await makePortalUser();
  await makePortalSeat(tenantId, client.userId, "buyer");
  await db.update(session).set({ lastSeenAt: new Date(), activeOrganizationId: tenantId }).where(eq(session.userId, staff.userId));
  const d = (await workspaceDetail(tenantId))!;
  expect(d.members).toContainEqual(expect.objectContaining({ userId: staff.userId, role: "admin", external: false }));
  expect(d.members).toContainEqual(expect.objectContaining({ userId: client.userId, role: "portal_buyer", external: true }));
  expect(d.sessions.find((s) => s.userId === staff.userId)).toMatchObject({ online: true, impersonated: false, activeHere: true });
  expect(JSON.stringify(d)).not.toContain("token");
  expect(await workspaceDetail("nope")).toBeNull();
});

test("revokeSession: the row goes and its cookie is signed out", async () => {
  const u = await makeUser();
  const [s] = await db.select().from(session).where(eq(session.userId, u.userId));
  expect(await revokeSession(s!.id)).toBe(true);
  expect(await auth.api.getSession({ headers: new Headers({ cookie: u.cookie }), query: { disableCookieCache: true } })).toBeNull();
  expect(await revokeSession(s!.id)).toBe(false);
});

test("admin procedures: a Workspace-signed-in operator only; me says why not", async () => {
  const plain = await makeUser();
  const op = await makeOperator();
  expect(await codeOf(call(adminRouter.workspaces.list, undefined, ctx()))).toBe("UNAUTHORIZED");
  expect(await codeOf(call(adminRouter.workspaces.list, undefined, ctx(plain.cookie)))).toBe("FORBIDDEN");
  expect((await call(adminRouter.workspaces.list, undefined, ctx(op.cookie))).rows.length).toBeGreaterThan(0);
  expect(await codeOf(call(adminRouter.workspaces.get, { id: "nope" }, ctx(op.cookie)))).toBe("NOT_FOUND");
  expect(await call(adminRouter.me, undefined, ctx(plain.cookie))).toEqual({ user: null, denial: "forbidden" });
  expect(await call(adminRouter.me, undefined, ctx(op.cookie))).toMatchObject({ denial: null, user: { id: op.userId } });
});
```

- [ ] **Step 2: Run, expect FAIL** — `bun test apps/server/test/admin-monitor.test.ts`.

- [ ] **Step 3: Implement** the three files and the export. Small grouped queries merged in JS are fine (orgs; members by org and external; online by org; AI by tenant). `// ponytail:` on `listWorkspaces` — every organization in one answer; page it when the list outgrows one screen.

- [ ] **Step 4: Run, expect PASS** — `bun test apps/server/test/admin-monitor.test.ts`; `bunx tsc -p apps/server/tsconfig.json --noEmit`.

- [ ] **Step 5: Commit** — `git add apps/server && git commit -m "feat(admin): the workspace monitor and the admin router"`.

---

### Task 6: The admin listener, Caddy, compose, runbook

**Files:**
- Create: `apps/server/src/admin/index.ts`
- Modify: `apps/server/src/index.ts`
- Modify: `Caddyfile`, `docker-compose.yml`, `DEPLOY.md`
- Create: `apps/server/test/admin-listener.test.ts`

**Interfaces:**
- Consumes: `adminRouter` (Task 5), `adminUrl` (Task 1), `syncOperators`/`adminEmails` (Task 3), `serve` (`serve.ts`).
- Produces: `adminApp = serve({ auth, router: adminRouter, title: "Confire admin API", routes: new Hono(), spaDist: "../admin/dist", port: 3002, origin: adminUrl })`.

- [ ] **Step 1: Write the failing test**

```ts
import staff from "../src/index.ts";
import { adminApp } from "../src/admin/index.ts";

test("the admin router answers on its own listener only, and writes only from its own origin", async () => {
  const op = await makeOperator();
  const req = (origin: string) => new Request("http://localhost:3002/api/openapi/workspaces/list", {
    method: "POST", headers: { origin, cookie: op.cookie, "content-type": "application/json" }, body: "{}",
  });
  expect((await adminApp.fetch(req("http://localhost:5190"))).status).toBe(200);
  expect((await adminApp.fetch(req("http://localhost:5173"))).status).toBe(403);
  expect((await staff.fetch(req("http://localhost:5173"))).status).toBe(404);
});
```

- [ ] **Step 2: Run, expect FAIL** — `bun test apps/server/test/admin-listener.test.ts`.

- [ ] **Step 3: Implement.** `admin/index.ts` exports `adminApp` (comment: the panel's one user shares the staff event loop, spec §4). `index.ts`, after `app`: `if (import.meta.main) { await syncOperators(adminEmails()); Bun.serve(adminApp); }` — comment: tests import this file and must not bind 3002; `bun --hot` reloads both listeners in place (verified).
  - `Caddyfile`: an `admin.{$DOMAIN}` site (`encode zstd gzip`, `reverse_proxy server:3002`) and its line in the header list.
  - `docker-compose.yml`: `ADMIN_EMAILS: ${ADMIN_EMAILS:-}` in `app-env`, with a comment (comma-separated; the only way to be an operator; read at startup). Publish nothing for 3002.
  - `DEPLOY.md`: §2 an `admin` A record like `app`'s; §5 `ADMIN_EMAILS`; §15 a "Platform admin" subsection — sign in at `admin.<DOMAIN>` with Google Workspace only, 2-Step Verification enforced in the Workspace admin console is the second factor (spec §9), changing `ADMIN_EMAILS` takes a server restart.

- [ ] **Step 4: Run, expect PASS** — `bun test apps/server/test/admin-listener.test.ts apps/server/test/origin-guard.test.ts`. Then `bun run dev:server` and `curl -s -X POST localhost:3002/rpc/me` → an oRPC `UNAUTHORIZED` body (not "connection refused"); save `apps/server/src/admin/index.ts` once and curl again — still answers.

- [ ] **Step 5: Commit** — `git add -A apps/server Caddyfile docker-compose.yml DEPLOY.md && git commit -m "feat(admin): the admin listener on :3002 and its host"`.

---

### Task 7: "Signed in as … — Back to admin" in both apps

**Files:**
- Create: `packages/ui/src/ImpersonationStrip.tsx`
- Modify: `packages/ui/src/i18n/parts/ui.{en,es,eu}.properties`
- Modify: `apps/server/src/orpc/router.ts` (`me`), `apps/server/src/portal/orpc/router.ts` (`me`)
- Modify: `apps/app/src/components/AppShell.tsx`, `apps/portal/src/components/PortalShell.tsx`
- Test: `apps/server/test/operator.test.ts`

**Interfaces:**
- Consumes: `impersonate` (harness, Task 3), `origins().admin` (Task 1).
- Produces: both `me` answers gain `impersonating: boolean` (`!!context.session.impersonatedBy`).
- Produces: `ImpersonationStrip({ name }: { name: string })` — a Critical `MessageStrip` (no close button): `UI_IMPERSONATING` with the name, and a `UI_BACK_TO_ADMIN` link that POSTs `/api/auth/admin/stop-impersonating` on its own origin (JSON `{}`) and then `hardRedirect(origins().admin)`.
- Keys: en `UI_IMPERSONATING=Signed in as {0}`, `UI_BACK_TO_ADMIN=Back to admin`; es `Sesión iniciada como {0}`, `Volver al panel`; eu `{0} gisa saioa hasita`, `Itzuli panelera`.

- [ ] **Step 1: Write the failing test**

```ts
test("me says when a session is an impersonation, in both apps", async () => {
  const { tenantId, slug } = await makeTenant();
  const staffUser = await makeUser("member", tenantId);
  const client = await makePortalUser();
  await makePortalSeat(tenantId, client.userId, "viewer");
  const op = await makeOperator();
  const me = (cookie: string) => call(router.me, undefined, { context: { headers: tenantHeaders(slug, cookie) } });
  const portalMe = (cookie: string) => call(portalRouter.me, undefined, { context: { headers: tenantHeaders(slug, cookie) } });
  expect((await me(staffUser.cookie)).impersonating).toBe(false);
  expect((await me(await impersonate(op.cookie, staffUser.userId))).impersonating).toBe(true);
  expect((await portalMe(await impersonate(op.cookie, client.userId))).impersonating).toBe(true);
});
```

- [ ] **Step 2: Run, expect FAIL** — `bun test apps/server/test/operator.test.ts`.

- [ ] **Step 3: Implement** the two `me` fields, the strip, the keys, and render the strip under each `ShellBar` in the shells' `header` fragment: `AppShell` `{me.data?.impersonating && <ImpersonationStrip name={user?.name ?? ""} />}`, `PortalShell` `{me.impersonating && <ImpersonationStrip name={me.user.name} />}`.

- [ ] **Step 4: Run, expect PASS** — the test; `bun --cwd apps/app build && bun --cwd apps/portal build`; `bunx tsc` for `packages/ui`, `apps/app`, `apps/portal`, `apps/server`.

- [ ] **Step 5: Commit** — `git commit -am "feat(admin): impersonation shows, and leads back to the panel"`.

---

### Task 8: The AI usage report, drawn by both apps

The panel draws the workspace's own `/usage` report (spec §5.3), so the drawing moves to `@confire/ui`; its texts stay in the staff app's `assistant` part and arrive through `getText` (as `NotificationsPopover` takes them).

**Files:**
- Create: `packages/ui/src/UsageReport.tsx`, `packages/ui/src/sortRows.ts`
- Modify: `apps/app/src/routes/$slug/usage.tsx`, `apps/app/src/reports/widgets.ts`, `packages/ui/package.json`

**Interfaces:**
- Produces: `type UsageReportData = Awaited<ReturnType<RouterClient<AppRouter>["assistant"]["usageReport"]>>`; `UsageReport({ report, error, getText }: { report: UsageReportData | undefined; error: Error | null; getText: (key: string, ...args: string[]) => string })` — everything `Usage()` drew, unchanged (busy, error strip, KPIs, charts, the people grid).
- Produces: `sortRows` moved verbatim to `@confire/ui/sortRows.ts`; `widgets.ts` re-exports it (its callers and tests unchanged).

- [ ] **Step 1: Move** the component body and its helpers (`Kpi`, constants) into `UsageReport.tsx`; `usage.tsx` keeps the route and becomes `useQuery(orpc.assistant.usageReport.queryOptions())` → `<UsageReport report={q.data} error={q.error} getText={…} />`. Add `"@ui5/webcomponents-react-charts": "^2.27.2"` to `packages/ui/package.json`; `bun install`.

- [ ] **Step 2: Verify nothing moved visibly** — `bun test apps/app packages/ui`; `bun --cwd apps/app build`; `bunx tsc` for `packages/ui` and `apps/app`. With `bun run dev`, `/<slug>/usage` looks as before (headless screenshot before/after per memory "Headless browser probe").

- [ ] **Step 3: Commit** — `git add -A packages/ui apps/app bun.lock && git commit -m "refactor(ui): the AI usage report as a shared component"`.

---

### Task 9: The admin SPA — scaffold, gate, workspaces list

**Files:**
- Create: `apps/admin/package.json`, `vite.config.ts`, `index.html`, `tsconfig.json`, `public/confire-logo.png` (copy `apps/app/public/confire-logo.png`)
- Create: `apps/admin/src/main.tsx`, `src/orpc.ts`, `src/auth-client.ts`, `src/i18n.ts`, `src/routes/__root.tsx`, `src/routes/index.tsx`, `src/components/Gate.tsx`, `src/components/AdminShell.tsx`
- Modify: root `package.json` (scripts), `apps/server/Dockerfile`

**Interfaces:**
- Consumes: `AdminRouter` (`@confire/server/admin-router`), `loginUrl`/`authUrl`/`hardRedirect`/`guardRedirect` (`@confire/ui/host.ts`), `Grid` (`@confire/ui/list-report/Grid.tsx`), `AuthLayout`/`AuthHead`/`AuthCard` (`@confire/ui/auth/AuthLayout.tsx`), `money` (`@confire/ui/money.ts`).
- Produces: `client: RouterClient<AdminRouter>`, `orpc` (`createTanstackQueryUtils`), `meQuery = orpc.me.queryOptions({ staleTime: Infinity, retry: false })` (`src/orpc.ts`); `authClient = createAuthClient({ plugins: [adminClient()] })` (`src/auth-client.ts`); `useI18n` (`src/i18n.ts`).

Decisions:
- `package.json` (`@confire/admin`): the portal's dependency set minus `@confire/config-engine`; `dev`/`build` scripts as the portal's.
- `vite.config.ts`: the portal's, port **5190** `strictPort`, proxy `/rpc`, `/api`, `/files` → `http://localhost:3002`.
- `index.html`: the portal's without the pre-app script and colour block; title "Confire admin".
- `src/orpc.ts`: `RPCLink({ url: "/rpc", interceptors: [UNAUTHORIZED → hardRedirect(loginUrl())] })` and **no** `callHeaders` (it would send a path segment like `workspaces` as `x-tenant`).
- `src/i18n.ts`: `messageBundle("@confire/admin", import.meta.glob("../../app/src/i18n/parts/assistant.en.properties", { query: "?raw", import: "default" }))` — the usage report's texts, English only — and `@confire/ui`'s English files only (`**/*{_en,.en}.properties`); then `await textsLoaded()`.
- `__root.tsx` `beforeLoad`: `ensureQueryData(meQuery)`; `UNAUTHORIZED` → `guardRedirect(loginUrl(), preload)`; component: `denial === "google"` → `<GoogleRequired />`, `"forbidden"` → `<NotOperator />`, else `<AdminShell><Outlet /></AdminShell>`.
- `Gate.tsx`: in `AuthLayout`. `GoogleRequired` — "Sign in with Google Workspace", one line saying the panel takes only a Workspace sign-in, button "Sign out and continue with Google" → `await authClient.signOut()` then `hardRedirect(loginUrl())` (spec §5.2: signed in, `/login` would bounce straight back). `NotOperator` — "This panel is for Confire's operators.", button "Sign out" → sign out, `hardRedirect(authUrl("/login"))`.
- `AdminShell.tsx`: `NavigationLayout` + `ShellBar` (branding "Confire admin", logo) + `SideNavigation` (Workspaces `/`, Users `/users`); the profile opens a menu with Sign out.
- `index.tsx` (Workspaces): a search `Input` filtering name/slug client-side; `Grid` columns Name, Created (date), Staff, Clients, Online (`—` when 0), AI (`$18.20 / $25` with `money(v, "USD")`); a row opens `/workspaces/$id`.
- Root `package.json`: `"dev:admin": "bun --cwd apps/admin dev"`, `"build:admin": "bun --cwd apps/admin build"`, `dev:admin` added to `dev`'s parallel list. Dockerfile: `&& bun run build:admin`, `EXPOSE 3000 3001 3002`.

- [ ] **Step 1: Create the files** per the decisions above; `bun install`.

- [ ] **Step 2: Build and type-check** — `bun --cwd apps/admin build && bunx tsc -p apps/admin/tsconfig.json --noEmit`. Expected: clean.

- [ ] **Step 3: Check the gate by hand** — `bun run dev` with `ADMIN_EMAILS=<a dev user's address>` in `.env`:
  - signed out, `http://localhost:5190/` → `http://localhost:5173/login?redirect=http%3A%2F%2Flocalhost%3A5190%2F`;
  - signed in with that user's password → the "Sign in with Google Workspace" page; its button → signed out at `/login`;
  - signed in as a non-operator → "This panel is for Confire's operators.";
  - as an operator (Google sign-in when `GOOGLE_CLIENT_ID` is set; else a session made by `makeOperator`, e.g. `bun --env-file=.env --preload ./scripts/test-preload.ts -e 'import { makeOperator } from "./apps/server/test/harness.ts"; console.log(await makeOperator())'` and its cookie set in a headless browser) → the workspaces list with real rows.

- [ ] **Step 4: Commit** — `git add -A apps/admin package.json bun.lock apps/server/Dockerfile && git commit -m "feat(admin): the admin SPA, its gate and the workspaces list"`.

---

### Task 10: Workspace page, users, account actions

**Files:**
- Create: `apps/admin/src/routes/workspaces.$id.tsx`, `apps/admin/src/routes/users.tsx`, `apps/admin/src/components/UserActions.tsx`
- Modify: `CLAUDE.md`

**Interfaces:**
- Consumes: `orpc.workspaces.get/usage`, `client.sessions.revoke` (Task 5), `authClient.admin.*` (Task 9), `UsageReport` (Task 8), `confirm`/`promptNote` (`@confire/ui/confirm.ts`), `toast` (`@confire/ui/toast.ts`), `ago` (`@confire/ui/format.ts`).
- Produces: `UserActions({ user, onDone }: { user: { id: string; name: string; email: string; banned: boolean }; onDone: () => void })`.

Decisions:
- `UserActions` (a menu button per row): **Sign in as** → `impersonateUser({ userId })`, then `hardRedirect(authUrl("/login"))` (the dispatcher lands on their place); **Ban** → `promptNote` for an optional reason → `banUser`; **Unban** → `unbanUser`; **Set password** → `promptNote` labelled "New password" → `setUserPassword`; **Revoke all sessions** → `revokeUserSessions`; **Delete** → `confirm` saying it is permanent (account, sessions, memberships; cannot be undone) → `removeUser`. A result with `error` → `toast(error.message)`; otherwise a short toast and `onDone()`.
- `workspaces.$id.tsx`: UI5 `ObjectPage`, title = name with slug and created date; sections:
  - **Sessions** — `Grid`: User, Staff/Client, Status (`Online` / "Last seen " + `ago(lastSeenAt)` / "Never"), "impersonated" marker when `impersonated`, Device (`userAgent`), IP, **Revoke** → `client.sessions.revoke({ id })`, then invalidate `workspaces.get`.
  - **Users** — `Grid`: Name, Email, Role (`portal_buyer` shown as "Client · buyer"), Banned, `UserActions`.
  - **AI use** — `<UsageReport report=… error=… getText={(k, ...a) => i18n.getText(k, ...a)} />` (`i18n = useI18n()`; a bare `i18n.getText` loses its `this`) over `orpc.workspaces.usage`.
- `users.tsx` (All users): `useQuery` over `authClient.admin.listUsers({ query: { limit: 100, searchValue, searchField: "email", searchOperator: "contains", sortBy: "createdAt", sortDirection: "desc" } })` (`// ponytail:` first 100 plus search; the plugin's offset paging when that runs short); `Grid`: Name, Email, Role, Banned, Created, `UserActions`; **Create user** opens a `Dialog` (name, email, password) → `createUser({ name, email, password })` — no role field (the operator has no `set-role`).
- `CLAUDE.md`: the processes section names `apps/admin` on the staff process's :3002 (`admin.<DOMAIN>`, spec link), `bun run dev`'s comment gains the admin `localhost:5190`, the type-check project list gains `apps/admin`, Caddy's site count gains `admin`.

- [ ] **Step 1: Create the three files and edit `CLAUDE.md`.**

- [ ] **Step 2: Build and type-check** — `bun --cwd apps/admin build`; `bunx tsc` for `apps/admin`, `apps/app`, `apps/portal`, `apps/server`, `packages/ui`.

- [ ] **Step 3: Full test run** — `bun test apps/server packages/ui apps/app`; then `bun test apps/server 2>&1 | grep -E "^\(fail\)" | sort | comm -13 /tmp/server-fail-baseline.txt -` → empty (no new failures).

- [ ] **Step 4: Walk the panel** (operator session as in Task 9 Step 3): a workspace page shows its sessions with an online dot for yourself in another tab, Revoke signs that tab out; ban/unban a test user; **Sign in as** a staff user lands in their workspace with the strip, **Back to admin** returns to `localhost:5190` still an operator; the same for a portal client; AI use draws for a workspace with `ai_usage` rows; All users lists, searches, creates a user.

- [ ] **Step 5: Commit** — `git add -A apps/admin CLAUDE.md && git commit -m "feat(admin): workspace page, all users, account actions"`.
