# Deploying Confire

`confire.ai` is a **demo and testing deployment**, not production: one VM on the founder's laptop,
switched on when needed. `app.confire.ai` (staff), `portal.confire.ai` (customers), `mcp.` and `admin.`,
and the marketing site on the apex all run in it.

```
 confire.ai, app., portal., mcp., admin., www.
   ─▶ Cloudflare (proxied CNAMEs, TLS) ─▶ Tunnel confire-demo-vm ─▶ VM: cloudflared ─▶ Caddy :80
        ├─▶ server :3000 (staff app, sign-in, MCP)  :3002 (admin)
        ├─▶ portal :3001 (customer portal, the site's demo form)
        └─▶ ~/site/current (the marketing site's files)
      Postgres (both processes)

 git commit on main ─▶ hook: deploy/vm.sh deploy ─▶ git push into the VM ─▶ update.sh builds the image there
 server ─HTTPS─▶ <label>.confire.app ─▶ Cloudflare Access ─▶ Tunnel ─▶ confire-agent (customer's box) ─▶ SAP B1
```

Everything in the VM is `docker-compose.yml` with `COMPOSE_PROFILES=full,tunnel`, configured by one
`.env`. Nothing in the code changes between dev and the VM: `DOMAIN=confire.ai` does it
(`apps/server/src/platform/tenant.ts`).

| | |
|---|---|
| VM | `~/vms/confire` (qcow2 over Ubuntu 26.04's cloud image, 4 vCPU, 6 GB, 40 GB) |
| Tool | `deploy/vm.sh`: `create`, `start`, `stop`, `status`, `deploy`, `site`, `ssh` |
| Login | `deploy/vm.sh ssh` (user `deploy`, the stack in `~/confire`; Claude Code installed) or `deploy/vm.sh ssh ubuntu` (sudo). SSH listens on `127.0.0.1:2222` only |
| Image | `confire:latest`, built in the VM from the commit it runs (no registry, no CI) |
| Deploy log | `~/vms/confire/deploy.log` on the laptop, plus a desktop notification per deploy |
| Secrets | `~/confire/.env` in the VM. Your password manager holds the only other copy |

| You want to… | Read |
|---|---|
| Switch it on or off, rebuild it | [§1](#1-the-vm) |
| Ship a change | [§2](#2-shipping-a-change) |
| Ship the marketing site | [§3](#3-the-marketing-site) |
| Migrations, backups, restore, psql | [§4](#4-the-database) |
| Cloudflare, mail, OAuth | [§5](#5-outside-services) |
| Connect a customer's SAP | [§6](#6-sap-agents) |
| Check on things | [§7](#7-day-to-day) |

---

## 1. The VM

```bash
deploy/vm.sh start     # the stack comes up by itself; the hosts answer ~45 s later
deploy/vm.sh stop      # a clean shutdown; meanwhile every host shows Cloudflare's tunnel error page
deploy/vm.sh status
```

Needs `qemu-base` and `libisoburn` (pacman) and KVM. The VM opens nothing to the network: Cloudflare
reaches it through the tunnel the `cloudflared` container dials out, so it works behind any router and
never clashes with dev's ports.

**Building it from scratch** (a lost disk, a new laptop):

1. `deploy/vm.sh create`: downloads the image, writes the cloud-init seed (users `ubuntu` with sudo and
   `deploy` in the `docker` group, both with your `~/.ssh/id_ed25519.pub`; Docker, unattended upgrades,
   rotated container logs; the repository cloned to `~deploy/confire`; Claude Code), boots it and waits
   for cloud-init.
2. Put the `.env` (below) in place: `scp -P 2222 env deploy@127.0.0.1:confire/.env`, then `chmod 600` it.
3. `deploy/vm.sh deploy`: pushes `main`, builds the image (the first build takes a while), creates the
   schema, starts everything, and ships the site.
4. Restore the latest dump ([§4](#restore)).

**`.env`:**

```ini
COMPOSE_PROFILES=full,tunnel
DOMAIN=confire.ai
SITE_SCHEME=http                 # Caddy serves plain HTTP: Cloudflare terminates TLS
TUNNEL_TOKEN=...                 # the tunnel's token (§5)

BETTER_AUTH_SECRET=...           # openssl rand -base64 32
POSTGRES_PASSWORD=...            # openssl rand -hex 32
RESEND_API_KEY=re_...            # unset = mail goes to the server log, and nobody can verify an account
DEMO_INBOX=                      # the site's demo requests; unset = the form shows its error page
                                 # (their CRM copy goes to the workspace the admin panel marks Confire's sales workspace)
SENTRY_DSN=                      # unset = no error reporting

# Sign-in buttons; Microsoft is also Settings → Email's mailbox connection (§5)
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
MICROSOFT_CLIENT_ID=...
MICROSOFT_CLIENT_SECRET=...

ADMIN_EMAILS=                    # admin.confire.ai's operators (§7), also notified of demo requests; read at every start
TICKETBAI_ENV=                   # unset = Gipuzkoa's pre-production (§7)

# SAP agents (§6). Unset CF_API_TOKEN refuses every pairing
AGENT_DOMAIN=confire.app
CF_API_TOKEN=...
CF_ACCOUNT_ID=...
CF_ZONE_ID=...
CF_ACCESS_CLIENT_ID=....access
CF_ACCESS_CLIENT_SECRET=...

# The assistant. Unset = off everywhere. Optional: ASSISTANT_MODEL, ASSISTANT_INTAKE_MODEL,
# ASSISTANT_EFFORT (default medium; the monthly AI limit is the workspace's band ceiling, or its override)
ANTHROPIC_API_KEY=sk-ant-...
# CRM prospecting (also needs the assistant): TheirStack's key for SAP B1 users found from job posts.
# Optional — a workspace can store its own in Settings → CRM, with its FullEnrich key
THEIRSTACK_API_KEY=

# Nightly dumps to R2 (§4). Unset = the backup container restart-loops, harmlessly
R2_ENDPOINT=
R2_BUCKET=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
BACKUP_PING_URL=
```

**Two secrets can never change:** `BETTER_AUTH_SECRET` signs sessions and encrypts every tenant's SAP
agent secret and Microsoft 365 token (`apps/server/src/platform/crypto.ts`). If you lose it, every agent pairs
again and every mailbox reconnects. `POSTGRES_PASSWORD` is read once, when the volume is created; to
change it, `ALTER USER confire PASSWORD '…'` first, then `.env`, then `docker compose up -d`. A dump
does not contain `.env`.

## 2. Shipping a change

**Commit to `main`; that is the deploy.** The hook (`deploy/hooks/post-commit`, also `post-merge`) runs
`deploy/vm.sh deploy` in the background after every commit or merge on `main`:

1. VM off → nothing now. `deploy/vm.sh start` runs the same deploy once it boots, so whatever `main`
   gained meanwhile ships then, all at once.
2. VM on, `main` already live (`~/deployed` in the VM) → nothing.
3. Otherwise: `git push --force` of `main` into the VM's checkout (`receive.denyCurrentBranch
   updateInstead`), then `deploy/update.sh` there: build the image (`confire:next`), refuse it if the
   schema changed without a migration, tag it `latest`, `drizzle-kit migrate` (a failure rolls back
   whole and the old version keeps serving), restart what changed, record `~/deployed`.
4. The site ships too when `apps/site` changed since its live build ([§3](#3-the-marketing-site)).

Deploys queue (one at a time; a later one ships the newest `main`). Each ends in a desktop notification,
*deployed* or *FAILED*, and its output is in `~/vms/confire/deploy.log`. After a failure, fix and commit
again, or rerun `deploy/vm.sh deploy`. It ships the **commit**, never uncommitted work, and only `main`:
work on a branch ships when it merges.

The hook is enabled once per clone: `git config core.hooksPath deploy/hooks`.

**Run the gates before committing**; the build checks neither types nor tests (it is only `vite build`):

```bash
for p in packages/{b1,config-engine,db,ui} apps/{server,app,portal,admin}; do
  bunx tsc -p $p/tsconfig.json --noEmit || echo "FAIL $p"
done
bun test
```

**Check it:** `curl -fsS https://app.confire.ai/api/auth/ok`, open the feature, and
`deploy/vm.sh ssh deploy 'cd confire && docker compose logs --since 10m server portal'`.

Never edit a tracked file in the VM: the next push refuses a dirty checkout. VM-only settings belong in
`.env`.

**What a deploy does not apply:**

| Change | Also do (in the VM's `~/confire`) |
|---|---|
| A new environment variable | Name it in `docker-compose.yml`'s `environment:` (`server`'s block is `portal`'s too), and put the value in `.env` before committing |
| A changed `.env` value | `docker compose up -d` |
| Better Auth's configuration | `bun run auth:generate`, then it is a schema change ([§4](#4-the-database)) |

**Rolling back:** `git revert <sha>` and commit; that deploys like any change. A commit that carries a
migration needs a new migration that undoes it instead.

## 3. The marketing site

`confire.ai` is `apps/site`, static files Caddy serves from `~/site/current`, so a restarting app never
takes it down. Its one dynamic part, the demo form, goes to the portal process, which mails `DEMO_INBOX`.

```bash
bun run test:site       # the dist tests need build:site first; the browser ones CHROME=<chromium>
deploy/vm.sh site       # by hand: build here, upload, switch ~/site/current in one rename (deploy/site.sh)
```

A commit on `main` that changes `apps/site` ships it by itself ([§2](#2-shipping-a-change)), built from
this working tree, so only while that matches `main`'s `apps/site` (otherwise the log says it skipped).
No image and no restart: a copy fix touches nothing else. The last five builds stay in
`~/site/releases`; to roll back, `cd ~/site && ln -sfn releases/<sha> current.tmp && mv -T current.tmp current`.

Before real launch: verify the domain in Google Search Console and Bing (DNS TXT) and submit
`/sitemap-index.xml`; Plausible and the ad pixel IDs go in `apps/site/src/site.config.ts`; check link
previews (LinkedIn Post Inspector, Meta Sharing Debugger); Lighthouse on `/`, `/es/`, `/eu/` (Performance
≥ 95, 100 elsewhere); the open items are each `[TO COMPLETE: …]` in `apps/site/src/content/legal/` and
`contactEmail`.

## 4. The database

Postgres 19, compose service `db`, volume `confire_postgres` (the cluster in its `19/docker`). It holds
everything but `.env`, uploads included. Every command below runs in the VM's `~/confire` (`deploy/vm.sh ssh`).

### Migrations

Dev syncs with `bun run db:push`; the VM only ever runs committed migrations (`update.sh`, never a
prompt). To make one: change `packages/db/src/schema/` (re-export a new file from `schema/index.ts`),
`db:push` while iterating, then `bun run db:generate --name <what_it_does>`, answering its rename
questions carefully (a wrong "drop" is data loss). **Read the SQL**, and commit it with the journal and
snapshot. While it runs, the old code is still serving, so:

- a `NOT NULL` column on a table with rows needs a `DEFAULT`;
- dropping or renaming takes two updates: first code that stops using it, then the drop;
- data moves are `db:generate --custom`, statements separated by `--> statement-breakpoint`.

`migrate` applies everything pending in one transaction. A file stamped older than the last applied
migration (two branches each generating one) is **skipped silently**: whichever merges second deletes
its file and journal entry, merges `main`, and generates again. Never edit an applied migration.

### Backups

```bash
deploy/vm.sh ssh deploy 'cd confire && docker compose exec -T db pg_dump -U confire -Fc confire' > confire-$(date -u +%Y%m%dT%H%MZ).dump
```

`-T` matters (a terminal corrupts the binary dump). A dump holds customer data and password hashes:
store it like a secret. With `R2_*` set, the `backup` service also dumps nightly at `BACKUP_AT` (UTC,
default 02:00) to the bucket, whose lifecycle rule keeps 30 days; `docker compose run --rm backup now`
takes one at once. It only runs while the VM is on.

### Restore

Take a dump first, in case the restore is the mistake. Then, with the file copied in
(`scp -P 2222 x.dump deploy@127.0.0.1:`):

```bash
docker compose stop server portal
docker compose exec -T db dropdb -U confire --force confire
docker compose exec -T db createdb -U confire confire
docker compose exec -T db pg_restore -U confire -d confire --no-owner < ~/x.dump
docker compose run --rm -T server bun --cwd packages/db drizzle-kit migrate
docker compose start server portal
```

Drop and recreate, never `pg_restore --clean`: that leaves newer tables behind and the next `migrate`
fails on them.

### psql

`docker compose exec db psql -U confire`. A live edit; never `db:push` against it.

### Major upgrade

Read the release notes' *Migration* section, move the tag in both `docker-compose.yml` (`db`) and
`deploy/backup.Dockerfile`, and commit. The deploy runs `deploy/pg-upgrade.sh` before `migrate`: it sees the
running cluster is older, stops `server` and `portal`, dumps every database to `~/pg-upgrade/`, lets compose
start the new image (a fresh cluster in its own `<major>/docker` directory; the old one stays on disk) and
restores into it. A minute or two down. **Dev:** `sh deploy/pg-upgrade.sh` once after pulling the bump, with
`bun run dev` stopped, and never a `docker compose up -d db` before it (that starts the new image empty, and
the script then has nothing to carry: revert the tag locally, `up -d db`, and run it).

If it stops halfway, `~/pg-upgrade/` stays and every deploy refuses until it is gone: restore its dumps by
hand (§Restore) or roll back (revert the tag; the old cluster is untouched), then delete it, since it holds
customer data. 17 → 19 also moved the volume (from 18 the images keep the cluster under
`/var/lib/postgresql/<major>/docker`): the old `confire_pgdata` goes with `docker volume rm confire_pgdata`
once the new one is trusted.

## 5. Outside services

**Cloudflare, `confire.ai`:** the tunnel `confire-demo-vm` (Zero Trust → Networks → Tunnels,
remote-managed) routes each of `confire.ai`, `www`, `app`, `portal`, `mcp`, `admin` to
`http://caddy:80`; its token is `TUNNEL_TOKEN`. Each name is a **proxied** CNAME to
`<tunnel id>.cfargotunnel.com`, and *Always Use HTTPS* is on. **No wildcard record, ever**: every
`*.confire.ai` host receives the session cookie, so a name pointing elsewhere could collect sessions.
Behind the tunnel every visitor reaches the server from cloudflared's address, so per-IP limits (the
demo form's) are shared; fine for demos.

**Mail (Resend):** `mail.confire.ai`, EU region (fixed at creation), its DKIM/MX/SPF records DNS-only,
`_dmarc` = `v=DMARC1; p=none`; a *Sending access* key is `RESEND_API_KEY`. Account mail comes from
`notify@`, a tenant's client mail from `<slug>@`.

**OAuth:** one redirect URI per provider on the sign-in host, `https://app.confire.ai/api/auth/callback/{google,microsoft}`
(dev adds `http://localhost:5173/…`). Microsoft also needs the optional `xms_edov` ID-token claim, or a
Microsoft address never counts as verified.

**Document mail** (a workspace's documents from its own Microsoft 365 mailbox,
`docs/superpowers/specs/2026-11-06-document-mail-design.md`) uses the same Microsoft app: redirect URI
`https://app.confire.ai/api/mail/microsoft/callback` (and dev's), delegated Graph permissions
`offline_access`, `openid`, `User.Read`, `Mail.Send`, `Mail.Send.Shared` and nothing that reads mail, and
publisher verification, without which most customers' tenants refuse consent.

**R2 backups (optional):** a bucket `confire-backups` in the EU jurisdiction with a 30-day lifecycle
rule, and an *Object Read & Write* token scoped to it alone; its keys and EU endpoint go in `R2_*`.

## 6. SAP agents

Each workspace reaches its customer's SAP B1 through `confire-agent`, a Windows service on the
customer's SAP server (`apps/agent`; `docs/superpowers/specs/2026-10-21-agent-autosetup-design.md`). The
server calls it at `https://<label>.confire.app`, a tunnel that dials out from the customer's side, so
their firewall needs no inbound rule; Confire creates the tunnel, its route and its DNS name itself at
pairing. **Agents live on `confire.app`, a separate registrable domain**, so the `confire.ai` cookie can
never reach a customer machine: never point a `confire.ai` name at a customer, and never serve anything
that sets a cookie under `confire.app`.

**One-time, Cloudflare:**

1. Zero Trust → *Access → Service credentials → Service Tokens → Create* `confire-cloud`: its Client ID
   and Secret are `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET` (an expiry means every agent call fails
   on that day).
2. *Access → Applications → Self-hosted* `Confire agents` on **`*.confire.app`**, one policy: **Service
   Auth**, Service Token = `confire-cloud`. This is the guard, and it exists before any agent does.
3. An API token with Account › Cloudflare Tunnel › Edit and Zone `confire.app` › DNS › Edit, **nothing
   else** (no Access permission, so a compromised server cannot lower the guard): `CF_API_TOKEN`. Plus
   `AGENT_DOMAIN=confire.app`, `CF_ACCOUNT_ID`, `CF_ZONE_ID` (confire.app's), then `docker compose up -d`.

ponytail: 1,000 tunnels per Cloudflare account; past that, Tunnels for Platforms or a second account.

**Per customer:** workspace setup's last step, or *Settings → SAP agent → New pairing code*, shows the
download link (`https://app.confire.ai/download/confire-agent.exe`) and a one-use code valid for 60
minutes. On the customer's server (Windows Server 2012 R2 or later; on 2012 R2 the Universal C Runtime,
KB2999226) run the exe as administrator (unsigned: SmartScreen → *More info → Run anyway*). It asks, and
tests with a real login:

- **SAP B1 Service Layer**: URL (`https://localhost:50000`), company, user, password.
- **Beas** (optional): URL with its path, user, password.
- **Printing** (optional, SAP API Gateway `https://<host>:60020`): each document prints with its type's
  default layout in SAP, which must be Crystal (a PLD default is refused and named).
- **Direct printing** (optional, Crystal over SQL Server, for a slow or broken API Gateway): needs the SAP
  Crystal Reports runtime for .NET, 64-bit, and a SQL login that reads the company database. Then
  *Settings → SAP agent → Print with → Direct*.
- **The pairing code**, last.

It installs to `C:\Program Files\Confire\Agent\` as the service `ConfireAgent`, settings in
`C:\ProgramData\Confire\agent.json` (Administrators and SYSTEM only), logs beside it. SAP credentials
never leave that file. One service serves every **connection** on the box: a company paired with one
workspace, each with its own port, secret and tunnel (production, a test company, another workspace).
The download writes its server's address into the exe, so an exe from a dev server pairs
with dev: one more connection beside the production ones. A box on another network reaches dev through
`bun run dev:pair` (`scripts/pair-relay.ts`: a quick tunnel to the pairing and download routes only,
whose address every dev download carries while it runs). `setup --server <url>` overrides it. *Settings → SAP agent* turns
*Connected* by itself. Check the guard once:
`curl -i https://<label>.confire.app/health` must be **refused by Access**
(`select agent_url from sap_connection` names the label).

**Later, run the exe again:** *Add a connection*, or per connection *Change company* (re-tests everything; Confire follows by itself and drops
the old company's cache — portal clients then see their CardCode's documents in the new company), *Change
SAP B1 / Beas / printing*, *Pair again* (moves a workspace to another server and retires the old
tunnel), *Remove this connection*; for the box, *Update* (offered when the exe is newer; never pushed), *Uninstall*. Quote write-back needs the
`U_CF_*` user-defined fields, which Confire installs itself once the agent connects.

## 7. Day to day

| What | Command |
|---|---|
| On / off / state | `deploy/vm.sh start` / `stop` / `status` |
| Deploys | `tail ~/vms/confire/deploy.log`; live commit: `deploy/vm.sh ssh deploy cat deployed` |
| Status, logs | `deploy/vm.sh ssh`, then in `~/confire`: `docker compose ps`, `docker compose logs -f --tail=200 server` |
| Disk, memory | `df -h /`, `docker system df`, `free -h`, `docker stats --no-stream` |
| OS updates | automatic; reboot with `deploy/vm.sh ssh ubuntu sudo reboot` |

**Assistant spend:** one `ai_usage` row per model call. Across workspaces:
`select tenant_id, sum(cost) from ai_usage where at >= date_trunc('month', now()) group by 1`. A
workspace at its AI ceiling (its band's, or the operator's override; `@confire/db/license`) is refused until the month turns. Assistant writes to SAP are
proposals a person posts, unless a workspace admin allows auto mode (Settings → Assistant) and the user
switches it on; a chat holding client content and a copy to an invoice still ask.

**External AI (MCP):** `https://mcp.confire.ai/mcp` is one connector for every workspace; users add it to
Claude or ChatGPT and sign in, and a workspace admin turns it on in Settings → Assistant (off answers
`MCP_OFF`). No SAP write over MCP happens without the user confirming in their AI. Who connected:
`select k.reference_id, c.name, count(distinct k.user_id), max(k.updated_at) from oauth_consent k join oauth_client c on c.client_id = k.client_id group by 1, 2`.
The signing keys are in the `jwks` table, so a restore brings them back.

**Platform admin:** `https://admin.confire.ai` opens only for an address in `ADMIN_EMAILS`, signed in with
Google Workspace on that address's domain (enforce its 2-Step Verification in the Workspace console).
Change operators by editing `ADMIN_EMAILS` and `docker compose up -d server`. *Sign in as* lasts an hour,
and what happens meanwhile is that user's.

**Invoicing (TicketBAI, Gipuzkoa):** in the panel's Settings, the issuer (with Gipuzkoa's test licence)
and the certificate (.p12, stored encrypted). Check against pre-production with
`bun scripts/tbai-prep.ts --p12 cert.p12 --password '…' --license TBAIGIPRE… --nif <NIF> --name '<legal name>' --annul`.
Production is a licence in Settings plus `TICKETBAI_ENV=prod`; numbering and the chain are per
environment. While an invoice is *not received*, nothing else issues (*Resend* posts it again);
*Rejected* → fix and *Re-issue*; warnings 008/010/012 mean the code is wrong, stop. A wrong amount is a
*Corrective invoice*; an invoice that should never have existed is *Annul*.
