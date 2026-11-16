# Deploying Confire

The runbook for production: `app.confire.ai` (staff), `portal.confire.ai` (customers), `confire.ai` (the
marketing site), one Hetzner VPS,
Cloudflare for DNS, tunnels and backups, Resend for mail, GitHub Actions for builds.

| You want to… | Read |
|---|---|
| Stand up production on a new server, or rebuild a lost one | [Part 1](#part-1-first-deploy), §1–§8, top to bottom |
| Ship a feature or a fix to the running app | [Part 2](#part-2-shipping-changes), §9–§10 |
| Change the schema, back up, restore, or look inside the database | [Part 3](#part-3-the-database), §11–§14 |
| Check on things | [§15](#15-day-to-day) |
| Launch, ship or roll back the marketing site (`confire.ai`) | [Part 4](#part-4-the-marketing-site), §16 |

```
 app.confire.ai    ─┐   Cloudflare DNS only (grey cloud)
 portal.confire.ai ─┼─▶ Hetzner VPS: Caddy :443 (Let's Encrypt) ─┬─▶ server :3000  staff app + sign-in
 confire.ai        ─┘                                            ├─▶ portal :3001  customer portal + the site's demo form
                                                                 └─▶ ~/site/current  the marketing site's files
                        Postgres (both servers) ─▶ backup ─▶ Cloudflare R2, nightly

 git push main ─▶ GitHub Actions: build image ─▶ ghcr.io/benataz02/confire ─▶ ssh: deploy/update.sh
 site workflow ─▶ GitHub Actions: build apps/site ─▶ ssh: deploy/site.sh (no image, no restart)

 server ─HTTPS─▶ <label>.confire.app ─▶ Cloudflare Access ─▶ Tunnel ─▶ confire-agent (customer's Windows box) ─▶ SAP B1
```

Everything on the VPS is `docker-compose.yml` with `COMPOSE_PROFILES=full`. The whole deployment is
configured by one `.env` file. Nothing in the code changes between dev and prod: `DOMAIN=confire.ai`
does it (`apps/server/src/tenant.ts`).

**This deployment:**

| | |
|---|---|
| Server | Hetzner `ubuntu-2gb-hel1-1` (CPX12, Helsinki), `95.217.187.52` / `2a01:4f9:c013:ab71::1` |
| Login | `ssh deploy@95.217.187.52` (SSH keys only). The stack lives in `~/confire` |
| Image | `ghcr.io/benataz02/confire`, tagged `:latest` and `:<commit sha>` |
| Secrets | `~/confire/.env` on the server. Your password manager holds the only other copy |

---

# Part 1: First deploy

**You will collect these secrets.** Keep each in your password manager as you go: `BETTER_AUTH_SECRET`,
`POSTGRES_PASSWORD`, the two Resend keys, the R2 keys, the OAuth client secrets, and the Cloudflare
Access service token and API token ([§8](#8-connecting-a-customers-sap-agent)). Agent secrets are
generated at pairing and never shown to anyone.

Rebuilding a lost server is the same path: §1, the same `.env` from your password manager, §6–§7, then
restore the latest dump ([§13](#13-restore)). Update the DNS records if the IP changed.

## 1. The server (Hetzner)

1. Hetzner Cloud Console → *Add server*:
   - **Location:** Helsinki, Nuremberg or Falkenstein.
   - **Image:** Ubuntu 24.04 or newer.
   - **Type:** the cheapest shared x86 plan with **2 GB RAM**. The image is built by GitHub Actions,
     not here.
   - **SSH key:** add yours. Without one, Hetzner mails a root password that is expired on arrival.
     Until it is changed, even key logins are refused.
   - **Firewall:** create one with inbound **TCP 22, 80, 443** (plus ICMP) and attach it. Do not use ufw:
     Docker's published ports bypass it. The database port is bound to 127.0.0.1 for that reason.
   - Write down the **IPv4 and IPv6 addresses**.
2. Prepare the box (as root, once):

   ```bash
   ssh root@<IP>
   apt update && apt upgrade -y
   apt install -y unattended-upgrades git        # security patches install themselves
   apt install -y docker.io docker-compose-v2     # Docker Engine + compose plugin, patched by the above

   # Keys only. 00- sorts before cloud-init's 50-cloud-init.conf, and sshd keeps the first value it reads.
   cat > /etc/ssh/sshd_config.d/00-confire.conf <<'EOF'
   PasswordAuthentication no
   KbdInteractiveAuthentication no
   PermitRootLogin prohibit-password
   EOF
   systemctl reload ssh

   # Swap: insurance for the memory peaks of two Bun processes + Postgres on 2 GB
   fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
   echo '/swapfile none swap sw 0 0' >> /etc/fstab

   # Container logs rotate instead of filling the disk
   cat > /etc/docker/daemon.json <<'EOF'
   { "log-driver": "local", "log-opts": { "max-size": "20m", "max-file": "5" } }
   EOF
   systemctl restart docker

   # A non-root user that runs the stack
   adduser --disabled-password --gecos "" deploy
   usermod -aG docker deploy
   mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/
   chown -R deploy:deploy /home/deploy/.ssh
   ```

3. Clone the repository. It is public, and the server only ever pulls:

   ```bash
   ssh deploy@<IP>
   git clone https://github.com/benataz02/confire.git ~/confire
   ```

   If the repository goes private, give the server a read-only GitHub *deploy key* and clone over SSH.
   The GHCR package then needs a `docker login ghcr.io` with a `read:packages` token as well.

## 2. DNS (Cloudflare)

Cloudflare dashboard → `confire.ai` → **DNS → Records**. Every record is **Proxy status: DNS only
(grey cloud)**:

| Type | Name | Content |
|---|---|---|
| A | `@`, `app`, `portal`, `mcp`, `admin` (five records) | `<IPv4>` |
| AAAA | `@`, `app`, `portal`, `mcp`, `admin` (five records) | `<IPv6>` |
| CAA | `@` | `0 issue "letsencrypt.org"` |
| A / AAAA (optional) | `www` | `<IPv4>` / `<IPv6>`: Caddy redirects it to the apex ([§16](#16-the-marketing-site)) |

The records are grey because with the proxy off, Caddy gets its own Let's Encrypt certificates over
HTTP. It also sees each visitor's real IP, which Better Auth's sign-in rate limiting is keyed on. With
the proxy on, every visitor would share Cloudflare's IPs, and both would need extra configuration.

Cloudflare adds its own certificate authorities to the CAA set. That does no harm, as long as
`letsencrypt.org` stays in it.

`mcp` is the MCP connector address ([§15](#external-ai-mcp)), this stack's own staff process behind
Caddy. `admin` is the platform admin panel ([§15](#platform-admin)), the staff process's second listener.

**No wildcard record (`*`), ever.** Every `*.confire.ai` host receives the session cookie. The only
other names under `confire.ai` are the mail records ([§3](#3-mail-resend)) and the optional `www`, which
only redirects. Customer agents live on
the separate domain `confire.app` ([§8](#8-connecting-a-customers-sap-agent)), and Confire writes their
DNS records there itself.

## 3. Mail (Resend)

Sign-up verification, password resets and staff notifications go out from
`notify@mail.confire.ai`; a tenant's client mail (invitations, project updates) from
`<slug>@mail.confire.ai` under its own name. Without a key, the app prints mail to the log and nobody can verify an
account. You need the key before the first sign-in.

1. resend.com → *Domains → Add domain* → `mail.confire.ai`. Set the **region to EU (Ireland)**. The
   region cannot be changed later.
2. Add the DNS records Resend shows (DKIM, MX and SPF, set to **DNS only**), then click *Verify*.
3. Add DMARC yourself: a `TXT` record named `_dmarc` with content `v=DMARC1; p=none`.
4. *API Keys → Create* → **Sending access** for `mail.confire.ai`. This is `RESEND_API_KEY`.

## 4. Backups bucket (Cloudflare R2)

This step can wait. Until it is done, the `backup` container restart-loops, and the manual dump in
[§12](#12-backups) is your only backup.

1. Cloudflare dashboard → **R2** (enable it once; the free tier is plenty) → *Create bucket*: name
   `confire-backups`, location **Jurisdiction: European Union**.
2. Bucket → *Settings → Object lifecycle rules → Add rule*: delete objects **30 days** after upload.
   Retention lives here; the backup job never deletes anything.
3. R2 → *Manage API tokens → Create API token*:
   - Permission **Object Read & Write**, applied to **only** `confire-backups`.
   - Copy the **Access Key ID**, the **Secret Access Key** and the **EU jurisdiction S3 endpoint**
     (`https://<account-id>.eu.r2.cloudflarestorage.com`).
4. Optional, recommended: a free check at healthchecks.io (period 1 day, grace 2 hours). Its ping URL
   is `BACKUP_PING_URL`. You get an email the first night a backup does not happen.

## 5. Configure

On the server, as `deploy`:

```bash
cd ~/confire
openssl rand -base64 32    # → BETTER_AUTH_SECRET
openssl rand -hex 32       # → POSTGRES_PASSWORD
nano .env
```

```ini
COMPOSE_PROFILES=full
DOMAIN=confire.ai

BETTER_AUTH_SECRET=<base64 from above>
POSTGRES_PASSWORD=<hex from above>
RESEND_API_KEY=re_...
# The marketing site's demo requests are mailed here (§16). Unset = every request gets the site's
# error page, and the request is only in the portal's log
DEMO_INBOX=

# Server errors to Sentry (project confire-server → Settings → Client Keys). Unset = none sent
SENTRY_DSN=https://...@....ingest.de.sentry.io/...

# Optional: Google / Microsoft sign-in. Unset leaves that button dead (Better Auth logs a warning at boot).
# The Microsoft pair is also the app workspaces connect their Microsoft 365 mailbox through (Settings →
# Email, document mail): without it, Settings → Email says no mailbox can be connected
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
MICROSOFT_CLIENT_ID=...
MICROSOFT_CLIENT_SECRET=...

# The platform admin panel's operators (§15 Platform admin), comma-separated: the only way to become
# one, applied at every server start. They sign in there with Google Workspace only (GOOGLE_* above)
ADMIN_EMAILS=

# TicketBAI invoicing (§15 Platform admin → Invoicing). Unset = Gipuzkoa's pre-production: every invoice
# is a TEST, numbered apart and never shown to a workspace. `prod` once the production licence exists
TICKETBAI_ENV=

# §8: SAP agents. Unset CF_API_TOKEN refuses every pairing (DOMAIN is set)
AGENT_DOMAIN=confire.app
CF_API_TOKEN=...
CF_ACCOUNT_ID=...
CF_ZONE_ID=...
CF_ACCESS_CLIENT_ID=....access
CF_ACCESS_CLIENT_SECRET=...

# The assistant: Claude (console.anthropic.com → API Keys). Unset = off for every workspace; each
# workspace is also off until its admin turns it on in Settings → Assistant. Optional, with defaults:
# ASSISTANT_MODEL (claude-sonnet-5-5: the chat and the reading), ASSISTANT_INTAKE_MODEL
# (claude-haiku-5-5: sorting a drop), ASSISTANT_EFFORT (high: the chat's; scripts/assistant-chat-eval.ts
# measures the others) and ASSISTANT_MONTHLY_LIMIT_USD (25, per workspace, per month)
ANTHROPIC_API_KEY=sk-ant-...

# §4; until these are set the backup container restart-loops
R2_ENDPOINT=https://<account-id>.eu.r2.cloudflarestorage.com
R2_BUCKET=confire-backups
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
BACKUP_PING_URL=https://hc-ping.com/...
```

```bash
chmod 600 .env
```

Each OAuth client gets one sign-in redirect URI, on the sign-in host. The portal signs in there too:

- **Google** (Cloud Console → Credentials → OAuth client, *Web application*):
  `https://app.confire.ai/api/auth/callback/google`.
- **Microsoft** (Entra → App registrations, multi-tenant):
  `https://app.confire.ai/api/auth/callback/microsoft`. Also add the optional `xms_edov` claim to the ID
  token. Without it, a Microsoft address never counts as verified.

For dev, add `http://localhost:5173/api/auth/callback/…` to the same clients.

**Document mail** (`docs/superpowers/specs/2026-11-06-document-mail-design.md`): the same Microsoft app
sends a workspace's quotations, orders, deliveries and invoices from its own Microsoft 365 mailbox.
In the app registration:

- **Redirect URIs** (Web): `https://app.confire.ai/api/mail/microsoft/callback`, and for dev
  `http://localhost:5173/api/mail/microsoft/callback`.
- **API permissions** → Microsoft Graph → *Delegated*: `offline_access`, `openid`, `User.Read`,
  `Mail.Send`, `Mail.Send.Shared`. No application permissions, and nothing that reads mail. Sign-in
  keeps asking for what it asks for today: the mail scopes are requested only by Settings → Email's
  Connect.
- **Publisher verification** (Branding & properties → link a verified Microsoft Partner Network ID).
  Most customers' tenants only let users consent to verified apps, and most IT departments only
  approve one.

What a customer's IT approves: Confire, *on behalf of the signed-in mailbox*, may sign in, read that
user's basic profile and send mail as them (and as the shared mailboxes they hold *Send As* on). It
cannot read any mail. Settings → Email shows the admin-consent link to send them
(`login.microsoftonline.com/organizations/adminconsent?client_id=…`). To cut a workspace off, its admin
disconnects in Settings → Email and removes Confire under the account's My Apps; Microsoft cannot
revoke one refresh token alone. Tokens are stored encrypted with `BETTER_AUTH_SECRET`, like the agent
secret below.

**Two secrets can never change:**

- `BETTER_AUTH_SECRET` signs every session and also **encrypts each tenant's SAP agent secret and
  Microsoft 365 mailbox token in the database** (`apps/server/src/crypto.ts`). If you lose it, every
  SAP agent must be paired again and every mailbox reconnected.
- `POSTGRES_PASSWORD` is read once, when the database volume is first created. Changing it later goes
  through [§14](#14-access-and-housekeeping).

The database backups do **not** contain `.env`. Your password manager is the only other copy.

## 6. The CI deploy key

Actions reaches the server with its own key. `authorized_keys` forces that key to run `update.sh` and
nothing else (`restrict`: no shell, no forwarding):

```bash
ssh-keygen -t ed25519 -N "" -C github-deploy -f ci_key        # on your machine
# on the server, appended to /home/deploy/.ssh/authorized_keys:
command="/home/deploy/confire/deploy/update.sh",restrict ssh-ed25519 AAAA… github-deploy
```

Then set these on GitHub (*Settings → Secrets and variables → Actions*), and delete `ci_key` afterwards:

| Kind | Name | Value |
|---|---|---|
| Secret | `DEPLOY_SSH_KEY` | the contents of `ci_key` |
| Secret | `DEPLOY_KNOWN_HOSTS` | the output of `ssh-keyscan -t ed25519 <IP>` |
| Variable | `DEPLOY_HOST` | `<IP>` |

**The site's key** is a second one, forced to `deploy/site.sh` the same way. The marketing site deploys
on its own ([§16](#16-the-marketing-site)), and this key can do nothing but that:

```bash
ssh-keygen -t ed25519 -N "" -C github-site -f site_key       # on your machine
# appended to /home/deploy/.ssh/authorized_keys:
command="/home/deploy/confire/deploy/site.sh",restrict ssh-ed25519 AAAA… github-site
```

On GitHub, add the secret `SITE_SSH_KEY` (the contents of `site_key`); the workflow reuses
`DEPLOY_KNOWN_HOSTS` and `DEPLOY_HOST`. Delete `site_key` afterwards.

The GHCR package needs no login. The image's `org.opencontainers.image.source` label links it to the
repository, and the package inherits the repository's public visibility.

## 7. First start and smoke test

Run the workflow once: GitHub → *Actions → deploy → Run workflow*, or `gh workflow run deploy`. It
builds and pushes the image, then runs `update.sh` on the server. That pulls the image, creates the
schema on the empty database (`drizzle-kit migrate`), and starts db, server, portal, caddy and backup.
If the Deploy step fails (for example, the key is not set up yet), the image is still pushed. Run
`~/confire/deploy/update.sh` on the server by hand.

```bash
docker compose ps              # all "running"; backup may say "restarting" only if an R2_* is missing
docker compose logs -f caddy   # watch for "certificate obtained successfully" for app. and portal.
```

Then:

1. `https://confire.ai` redirects to `https://app.confire.ai/login`.
2. `https://portal.confire.ai/` loads.
3. Sign up at `https://app.confire.ai/signup`. The verification mail arrives (check spam on the first
   try) and signs you in.
4. Workspace setup asks for a company name and a URL slug, which becomes `app.confire.ai/<slug>/`.
   Then it shows the SAP agent's download link and a pairing code ([§8](#8-connecting-a-customers-sap-agent));
   *Not now — Sign out* leaves that for later.
5. Once R2 is set up, run one backup by hand and check that it appears in the bucket:
   `docker compose run --rm backup now`.

## 8. Connecting a customer's SAP agent

Each workspace reaches its customer's SAP B1 through `confire-agent`, a Windows service on the
customer's SAP server (`apps/agent`, Go; design in `docs/superpowers/specs/2026-10-21-agent-autosetup-design.md`).
The cloud calls it at `https://<label>.confire.app`, a Cloudflare Tunnel hostname: the tunnel dials out
from the customer's side, so their firewall needs no inbound rule. Confire creates the tunnel, its
route and its DNS name itself, when the agent pairs. Nobody opens the Cloudflare dashboard per customer,
and nobody copies a secret.

**Agent hostnames live on `confire.app`, a separate registrable domain**, so the `confire.ai` session
cookie can never reach a customer machine, whatever happens to Access. Never point a `confire.ai`
name at a customer, and never serve anything that sets a cookie under `confire.app`. In front of every
`confire.app` name sits one wildcard Access application, which admits Confire's service token and
nothing else. Labels are random (`k3x9q2m7ab.confire.app`), so DNS does not list the customers.

### One-time: Cloudflare

1. **Zero Trust** (free plan; pick any team name). Then *Access → Service credentials → Service
   Tokens → Create*: name `confire-cloud`. Copy the **Client ID** and **Client Secret** into `.env` as
   `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`. The secret is shown only once. If you give the
   token an expiry, put its renewal in your calendar: once it expires, every agent call fails.
2. *Access → Applications → Add → Self-hosted*: name `Confire agents`, public hostname
   **`*.confire.app`** (subdomain `*`, domain `confire.app`). Add one policy, action **Service Auth**,
   including **Service Token = `confire-cloud`**, and nothing else. This is the guard. It exists before
   any agent hostname does, so there is no per-customer step to get wrong.
3. *My Profile → API Tokens → Create Token → Custom*:
   - Account › **Cloudflare Tunnel** › Edit
   - Zone `confire.app` › **DNS** › Edit

   Nothing else. In particular **no Access permission**: the server cannot weaken the guard, so a
   compromised server cannot open customer machines to the world. Put it in `.env` as `CF_API_TOKEN`.
4. Add to `.env`: `AGENT_DOMAIN=confire.app`, `CF_ACCOUNT_ID` (any zone's overview page, right
   column), and `CF_ZONE_ID` (the `confire.app` zone's overview). Then `docker compose up -d` so the
   server reads them. Check: a pairing code typed into an agent pairs, rather than failing with
   "cannot pair agents yet".

ponytail: 1,000 tunnels per Cloudflare account. Past that: *Tunnels for Platforms*, or a second account.

### Per customer

**In Confire:** workspace setup's last step, or *Settings → SAP agent → New pairing code*, shows the
download link `https://app.confire.ai/download/confire-agent.exe` and a code such as `K7QM-2XPA`. The
code is valid for 60 minutes and works once; *New code* replaces it.

**On the customer's Windows server**, the one that reaches the Service Layer (Windows Server 2012 R2
or later; on 2012 R2 the Universal C Runtime, KB2999226, which cloudflared needs):

1. Download the agent (the link above, typed in a browser there) and double-click it. It asks for
   administrator rights. It is unsigned, so Windows SmartScreen warns on first run: *More info → Run
   anyway*.
2. Answer its questions. Each section is tested with a real login before it is kept:
   - **SAP B1 Service Layer**: URL (`https://localhost:50000`), company database, user, password.
   - **Beas**: optional. Its URL including its path, bearer (its own `Login`, the default) or basic sign-in, user, password.
   - **Printing** (SAP API Gateway): optional. URL (`https://<SL host>:60020`), user, password. Each
     document prints with its default layout in SAP B1 (Report and Layout Manager; a customer's own
     default wins), which must be a Crystal layout: Confire refuses a PLD default and names it. Agents
     before this asked for a layout per document type; Confire now ignores those, so check each
     company's defaults for quotations, orders, deliveries and invoices when it updates.
   - **Direct printing** (Crystal, SQL Server): optional, for a B1 whose API Gateway cannot print or
     prints slowly. It needs the **SAP Crystal Reports runtime for .NET, 64-bit**, installed on this
     server (Control Panel lists it, e.g. 13.0.31.4010) and a SQL Server login that reads the company
     database: server (default: the Service Layer's host), user, password. The test signs in, reads
     the layouts (`RDOC`) and loads the runtime, and prints the runtime's version. Then switch the
     workspace in *Settings → SAP agent → Print with → Direct*; the API Gateway stays the default.
   - **The pairing code**, last, so a long SAP section cannot use up its hour.
3. It installs itself: `C:\Program Files\Confire\Agent\` (with `cloudflared` and `confire-print.exe` embedded), the service
   `ConfireAgent` (automatic start, restarts on failure), and `C:\ProgramData\Confire\agent.json`
   (Administrators and SYSTEM only). Logs go to `C:\ProgramData\Confire\logs\`. When it prints
   *Tunnel… ✓ connected*, Confire's page turns green by itself.

The SAP credentials stay in `agent.json` and never reach the cloud; pairing sends the company's name
and nothing else. The agent listens on `127.0.0.1` only. Port 4000, or a free port if 4000 is taken.

**Check** (the first time, and whenever something looks off):

- Confire: *Settings → SAP agent* says *Connected*, with the agent version, Beas and printing as
  configured. A B1 list (e.g. Business Partners) loads.
- From anywhere, `curl -i https://<label>.confire.app/health` is **refused by Access**. That proves the
  guard works. The label is the agent URL in the server log, or `select agent_url from sap_connection`.
- With the token headers, it answers:

  ```bash
  curl -H "CF-Access-Client-Id: <id>" -H "CF-Access-Client-Secret: <secret>" https://<label>.confire.app/health
  ```

### Later, on the SAP server

Run the exe again (double-click, or `confire-agent setup` in an elevated prompt). It offers:

- **Change company**: re-tests SAP B1, Beas, printing and direct printing against the new company, asking for
  credentials only where the old ones fail, then restarts the service. Confire follows by itself: its
  next call learns the new company, drops the old company's cached data and refills. Hand-editing
  `companyDb` in `agent.json` and restarting the `ConfireAgent` service does the same. **Portal clients
  then see the documents of their CardCode in the new company.** Between copies of one company (test ↔
  production) that is the same partner; in an unrelated company it may be someone else.
- **Change SAP B1 / Beas / printing / direct printing**: credentials, URLs. No new code needed. A print layout is
  changed in SAP B1 itself (the document type's default); Confire picks it up within 2 hours.
- **Pair again**: needs a new code. Use it to move a workspace to another server: pairing the new one
  retires the old tunnel and replaces the agent secret, so a forgotten old server stops serving.
- **Update**: offered when the exe you run is newer than the installed one. It keeps its settings.
  *Settings → SAP agent* says when an update is available. Updates are never pushed: that would let
  Confire put code onto customers' SAP servers.
- **Uninstall** (also `confire-agent uninstall`): the service, its files and its settings.

One SAP-side precondition: the `U_CF_Key` user-defined field must exist in the customer's company
database, or quote write-back refuses to run. That is by design: the field is what stops a quotation
being posted twice.

---

# Part 2: Shipping changes

## 9. Updating

**`main` is production.** Every push to it deploys (`.github/workflows/deploy.yml`):

1. Build the image on GitHub's runner.
2. Refuse it if the schema changed without a migration.
3. Push it to GHCR.
4. Run `deploy/update.sh` on the server: `git pull`, pull the image, `drizzle-kit migrate`, restart
   what changed, prune old images.

The run takes a few minutes, and each restart means a few seconds of downtime. Never force-push
`main`: the server's `git pull --ff-only` refuses a rewritten history and stops the deploy.

### A feature, start to finish

1. **Branch from `main`**, or merge `main` into the branch you already have. That brings the
   committed migrations in `packages/db/drizzle/`.
2. **Build it in dev** (`bun run dev`). For a schema change, follow [§11](#11-schema-migrations):
   `db:push` while you iterate, then `db:generate` once the schema has settled.
3. **Run the gates CI does not run.** The image build is only `vite build`, which does not typecheck
   and runs no tests. A type error in the server, or a failing test, ships unless you catch it here:

   ```bash
   for p in packages/{b1,config-engine,db,ui} apps/{agent,server,app,portal}; do
     bunx tsc -p $p/tsconfig.json --noEmit || echo "FAIL $p"
   done
   bun run test:engine && bun run test:ui && bun run test:app && bun run test:server   # server: needs the dev db
   ```

4. **Merge to `main`** with a PR or a push. That is the deploy.
5. **Watch it:** `gh run watch`, or the Actions tab. When a step fails:

   | Step | Usually means | Fix |
   |---|---|---|
   | build (`docker build`) | `bun install --frozen-lockfile` or a Vite build failed | Run `bun install` and commit `bun.lock`; `bun run build:app` / `build:portal` locally |
   | Schema changes have a migration | The schema changed but nothing was generated | `bun run db:generate`, commit `packages/db/drizzle/`, push |
   | Deploy | `git pull` refused, the pull failed, or a migration failed. The server's output is in the log | Fix, then *Re-run jobs*, or `ssh deploy@95.217.187.52 ~/confire/deploy/update.sh` |

   Nothing after a failed step runs. A failed migration is rolled back whole, and the old version
   keeps serving.
6. **Check it:**
   - `curl -fsS https://app.confire.ai/api/auth/ok https://portal.confire.ai/api/auth/ok`
   - Open the feature.
   - On the server: `docker compose logs --since 10m server portal`.
   - Sentry, project `confire-server`: new issues under `release:<sha>` are this deploy's.
   - `git -C ~/confire log -1 --oneline` is the commit that is running.

### Rolling back

- **The normal way:** `git revert <sha>` and push. The previous code then deploys like any change.
  This does not work for a commit that carries a migration: its schema is already in the database.
  Write a new migration that undoes it instead ([§11](#11-schema-migrations)).
- **The fast way**, while you work out the fix: in the server's `.env`, set
  `CONFIRE_TAG=<full sha of the last good commit>`, then run `docker compose up -d server portal`.
  Every commit `main` has built is on GHCR under its sha. Delete the line once the fix is out:
  until then, every deploy keeps starting that old image.

## 10. Changes a push does not apply

| Change | Also do |
|---|---|
| A new environment variable the code reads | Add it to `docker-compose.yml`. A container receives only the variables named in its `environment:` block, and `server`'s block is `portal`'s too. Put the value in the server's `.env` **before** you push. |
| A changed `.env` value (rotated key, OAuth credentials, `BACKUP_AT`) | `docker compose up -d`. It recreates only the containers whose settings changed. |
| `Caddyfile` (all three hosts, the apex's site included) | After the deploy, run `docker compose up -d --force-recreate caddy`. The file is bind-mounted, and `git pull` swaps in a new file, so the running Caddy keeps the old one. `up -d` does not notice the change, and `caddy reload` would re-read the stale copy. |
| Better Auth configuration (plugins, extra fields in `auth.ts`) | `bun run auth:generate`. It is then a schema change ([§11](#11-schema-migrations)). |
| The Postgres version | [§14](#14-access-and-housekeeping). |

Never edit a tracked file on the server. `git pull --ff-only` then refuses, and every later deploy
stops at its first line. Server-only settings belong in `.env`, which git ignores.

---

# Part 3: The database

Postgres 17, the compose service `db`, data in the Docker volume `confire_pgdata`. The database holds
everything except `.env`, uploaded project files included (`project_file`).

## 11. Schema migrations

Dev and production change the schema differently:

- **Dev** syncs with `bun run db:push`. It is fast, it prompts, and it is fine to throw away.
- **Production** only ever runs committed migrations. `update.sh` runs `drizzle-kit migrate` before the
  new code starts, and it never prompts. `0000_init` is the baseline, and every later file in
  `packages/db/drizzle/` is one change.

**Making one:**

1. Change `packages/db/src/schema/`. A new schema file must be re-exported from `schema/index.ts`.
2. `bun run db:push` while you iterate.
3. `bun run db:generate --name <what_it_does>` once the schema has settled. Any question (is this a
   rename, or a drop plus an add?) is asked here, in dev. Answer it carefully: a wrong "drop" is data
   loss in production.
4. **Read the generated SQL.** It is exactly what production will run. Then commit the `.sql` file,
   `meta/_journal.json` and the snapshot, all together with the schema change.

**What to look for in the SQL.** While a migration runs, the old code is still serving. Shape changes
so both versions can live with the schema:

- **Adding a `NOT NULL` column to a table with rows** needs a `DEFAULT`, or the migration fails.
- **Dropping or renaming a column or table takes two deploys.** First ship code that no longer uses it,
  then ship the migration that drops it.
- **Moving or backfilling data** needs a custom migration. `bun run db:generate --custom --name
  backfill_x` writes an empty `.sql` file for you to fill in. Separate statements with
  `--> statement-breakpoint`.

**How `migrate` behaves:**

- It applies every pending file **in one transaction**. If one statement fails, nothing is applied,
  the deploy stops, and the old version keeps running. Fix it with a new commit. A migration that has
  run in production is never edited or deleted; you undo it with another migration.
- It decides what is pending by the `when` timestamp in `meta/_journal.json`, compared with the
  newest applied one. **A file stamped older than the last applied migration is skipped silently.**
  This can happen when two branches each generate a migration. Whichever merges second must delete
  its own generated file and journal entry, merge `main`, and run `db:generate` again.
- Applied migrations are listed in `drizzle.__drizzle_migrations`.

**Rehearse a risky migration** against a copy of production, on your machine:

```bash
ssh deploy@95.217.187.52 'cd confire && docker compose exec -T db pg_dump -U confire -Fc confire' > prod.dump
docker compose exec -T db createdb -U confire rehearsal
docker compose exec -T db pg_restore -U confire -d rehearsal < prod.dump
DATABASE_URL=postgres://confire:confire@localhost:5432/rehearsal bun --cwd packages/db drizzle-kit migrate
docker compose exec -T db dropdb -U confire rehearsal && rm prod.dump   # customer data: don't keep it
```

## 12. Backups

**Nightly, once R2 is set up ([§4](#4-backups-bucket-cloudflare-r2)).** The `backup` service dumps the
whole database every night at 02:00 UTC to `confire-backups/confire-<timestamp>.dump`. R2 keeps each
dump for 30 days. To change the time, set `BACKUP_AT=HH:MM` (UTC) in `.env` and run
`docker compose up -d backup`. To take one now, run `docker compose run --rm backup now`.

**By hand, to your machine.** Do this before a risky migration or a restore, and as the only backup
until R2 exists:

```bash
ssh deploy@95.217.187.52 'cd confire && docker compose exec -T db pg_dump -U confire -Fc confire' > confire-$(date -u +%Y%m%dT%H%MZ).dump
```

`-T` matters: without it Docker allocates a terminal, which corrupts the binary dump. A dump holds
customer data and every user's password hash, so store it like a secret.

## 13. Restore

First take a dump of the current state ([§12](#12-backups)), in case the restore is the mistake. Then,
on the server, with the `.dump` file copied there (`scp file.dump deploy@95.217.187.52:`):

```bash
cd ~/confire
docker compose stop server portal
docker compose exec -T db dropdb -U confire --force confire
docker compose exec -T db createdb -U confire confire
docker compose exec -T db pg_restore -U confire -d confire < ~/confire-<timestamp>.dump
docker compose run --rm -T server bun --cwd packages/db drizzle-kit migrate   # if the dump predates a migration
docker compose start server portal
```

The restore drops the whole database rather than using `pg_restore --clean`. `--clean` would leave
behind tables created after the dump, and the next `migrate` would then fail on them. Test a restore
once, early, while nothing depends on it. The rehearsal in [§11](#11-schema-migrations) is one.

## 14. Access and housekeeping

**psql on the server:** `docker compose exec db psql -U confire`. Inside the container, no password is
needed.

**From your machine**, through an SSH tunnel, since the port is bound to the server's loopback only:

```bash
ssh -N -L 5433:127.0.0.1:5432 deploy@95.217.187.52        # leave it running
psql postgres://confire:<POSTGRES_PASSWORD>@localhost:5433/confire
DATABASE_URL=postgres://confire:<POSTGRES_PASSWORD>@localhost:5433/confire bun --cwd packages/db drizzle-kit studio
```

Anything you change there is a live production edit. **Never run `db:push` or `migrate` against the
tunnel.** The schema changes only through `update.sh`. A `push` would change it without a migration
file, and the next `migrate` would then fail on it.

**Useful queries:**

```sql
select pg_size_pretty(pg_database_size('confire'));
select relname, pg_size_pretty(pg_total_relation_size(relid)) from pg_stat_user_tables
  order by pg_total_relation_size(relid) desc limit 10;   -- project_file (uploads) and sap_cache (the SAP cache) grow
select id, created_at from drizzle.__drizzle_migrations order by id;
```

Nothing needs scheduling. Autovacuum handles the churn of the masterdata cache's delete-and-refill.

**Changing `POSTGRES_PASSWORD`.** The variable only takes effect when the volume is first created, so
change the password in the database first, then in `.env`:

```bash
docker compose exec db psql -U confire -c "ALTER USER confire PASSWORD '<openssl rand -hex 32>'"
nano .env                      # POSTGRES_PASSWORD=<the same value>
docker compose up -d
```

**A major Postgres upgrade** (17 → 18) cannot reuse the volume. The procedure is: dump, then a new
volume, then restore. `postgres:17` appears in `docker-compose.yml` and `deploy/backup.Dockerfile`, and
the two must move together. 17 is supported until November 2029; plan the upgrade as its own
maintenance window.

---

## 15. Day to day

| What | Command (in `~/confire`) |
|---|---|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f --tail=200 server` (or `portal`, `caddy`, `backup`) |
| Running version | `git log -1 --oneline` |
| Restart one | `docker compose restart server` |
| Deploy by hand | `./deploy/update.sh` |
| Backup now | `docker compose run --rm backup now` (R2) or [§12](#12-backups)'s manual dump |
| psql | `docker compose exec db psql -U confire` |
| Disk | `df -h /` and `docker system df` |
| Memory | `free -h` and `docker stats --no-stream` |
| OS updates | Automatic (`unattended-upgrades`). Reboot now and then (`ssh root@95.217.187.52 reboot`); the stack comes back by itself |

Certificates renew themselves (Caddy). Old images are pruned on every deploy. Nothing else is
scheduled.

### Assistant spend

Every model call is a row in `ai_usage` (cost in USD, from the token counts and the price table in
`apps/server/src/assistant/usage.ts`). A workspace's admin sees its own month in Settings → Assistant;
across workspaces, on the server:

```bash
docker compose exec db psql -U confire -c "select tenant_id, sum(cost) from ai_usage where at >= date_trunc('month', now()) group by 1"
```

`assistant-eval` in `tenant_id` is Confire's own eval runs (`scripts/assistant-eval.ts`). A workspace
at `ASSISTANT_MONTHLY_LIMIT_USD` is refused until the month turns; raising the limit is an `.env`
change plus `docker compose up -d`.

### Assistant writes to SAP

The assistant can create, change and copy SAP records (Quotations, Orders, BusinessPartners, Items,
and the document copies), as the agent's one SAP user — every write in SAP's own log is that user's,
whoever asked. By default each write is a proposal a person posts with a click in the chat. A
workspace's admin may allow **auto mode** (Settings → Assistant), after which each user may switch it on
for themselves beside the chat box; even then a chat holding a client's files and a copy to an invoice
still ask. To see who has it on:

```bash
docker compose exec db psql -U confire -c "select s.tenant_id, s.b1_auto_write, count(u.user_id) as users_on from assistant_settings s left join ui_user_state u on u.tenant_id = s.tenant_id and u.key = 'assistant:autoWrite' group by 1, 2"
```

Turning the workspace switch off stops auto mode at once for everyone in it.

### External AI (MCP)

`https://mcp.confire.ai` is one connector address for every workspace (assistant spec §4.10). A user adds
it to Claude or ChatGPT as a custom connector and signs in with their Confire account; the consent says
which workspace (their one staff membership), and the token carries it. A workspace's admin turns it on in
Settings → Assistant → *External AI (MCP)*, which is off by default; off, every call answers 403 `MCP_OFF`.
Over MCP no SAP write is ever automatic: each one asks the user to confirm in their AI first. Clients
register themselves (open dynamic client registration); access tokens are JWTs and never stored, so the
consents are the record of who connected what, per workspace:

```bash
docker compose exec db psql -U confire -c "select k.reference_id as tenant_id, c.name, count(distinct k.user_id) as users, max(k.updated_at) as last_consent from oauth_consent k join oauth_client c on c.client_id = k.client_id group by 1, 2 order by 4 desc"
```

The signing keys are in the `jwks` table (the JWT plugin creates them on first use), so a restore brings
them back with everything else and nothing is in `.env`. To try it on a dev machine, Claude Code is the
client: `claude mcp add --transport http confire http://mcp.localhost` (`bun run dev` forwards port 80;
it needs `net.ipv4.ip_unprivileged_port_start=80` once, which `dev:mcp` prints).

### Platform admin

`https://admin.confire.ai` is Confire's own panel (spec `docs/superpowers/specs/2026-11-16-admin-panel-design.md`):
every workspace with who is online and its AI spend, every user account (ban, password, sessions, sign
in as them). It opens only for an address in `ADMIN_EMAILS` (§5), signed in **with Google Workspace on
that address's own domain** — a password sign-in of the same account gets "Sign in with Google
Workspace". Its second factor is the Workspace's 2-Step Verification, which code cannot check: enforce it
for the operator's account in the Google Workspace admin console (a passkey or security key preferably)
before the first use.

- Adding or removing an operator: edit `ADMIN_EMAILS`, then `docker compose up -d server` (read at
  start; the server makes exactly those verified accounts operators and every other one a user).
- *Sign in as* swaps the operator's session for the user's for an hour; the user's app shows a strip
  with *Back to admin*. What is done meanwhile is that user's, assistant spend included.
- Deleting a user is permanent.

#### Invoicing (TicketBAI, Gipuzkoa)

The panel issues Confire's invoices to workspaces (spec §5.5): typed by hand, signed and sent to Gipuzkoa
by Confire's own TicketBAI code, mailed as a PDF from `facturacion@mail.<DOMAIN>`, marked paid by hand.
A workspace gives its billing details in onboarding (or Settings → Billing; older workspaces see a notice).

- **First time** (pre-production): in the panel's Settings fill in the issuer (legal details, IBAN, the
  software block) with Gipuzkoa's **test** licence, and upload the certificate (.p12/.pfx and its
  password, stored encrypted; the panel shows only whom it names and until when). Then, on a machine
  with the same certificate, run the real check — it posts to Gipuzkoa's pre-production and fails on any
  rejection or warning:
  `bun scripts/tbai-prep.ts --p12 cert.p12 --password '…' --license TBAIGIPRE… --nif <Confire's NIF> --name '<legal name>' --annul`
- **Switching to production**: once the software is registered and the production licence issued, put
  it in Settings, set `TICKETBAI_ENV=prod` in `.env`, `docker compose up -d server`. Numbering and the
  chain are per environment, so production starts at `F<year>-1`; test invoices stay badged TEST.
- **Renewing the certificate** is an upload in Settings, not a deploy; the panel warns 30 days before
  it expires, and refuses to issue once it has.
- **A stuck invoice**: while one is *not received* (Gipuzkoa down, network) nothing else can be issued —
  *Resend* posts the same file again. *Rejected* means fix the cause (its lines, the workspace's billing
  details, the issuer) and *Re-issue* (same number, current date). Warnings 008/010/012 mean the
  TicketBAI code itself is wrong: stop and check before issuing more.
- **Wrong amount** → *Corrective invoice* (series `R<year>`, by differences). **Should never have
  existed** → *Annul* (open, unpaid invoices only).

---

# Part 4: The marketing site

## 16. The marketing site

`confire.ai` is `apps/site`: static HTML that Caddy serves from `~/site/current` itself, so a
restarting app never takes it down. Its only dynamic part is the demo form, `POST /api/demo-request`,
which Caddy sends to the `portal` process. That mails `DEMO_INBOX`, Reply-To the requester. The design
record is `docs/superpowers/specs/2026-10-30-marketing-site-design.md`.

**It deploys on its own.** The *site* workflow (`.github/workflows/site.yml`, *Run workflow* in the
Actions tab) builds `apps/site` and runs its gates. It then streams `dist` over the site's key
([§6](#6-the-ci-deploy-key)) to `deploy/site.sh`. That script unpacks the build into
`~/site/releases/<sha>` and switches the `current` link in one rename, with no image and no restart.
The `Caddyfile`, the compose mount and the demo route are app changes, and they ship with an app
release ([§9](#9-updating)).

### First launch

1. Set `DEMO_INBOX` in `.env` (§5). It must be an address that receives mail.
2. Deploy the app release that carries the site's `Caddyfile`, compose mount and demo route (§9).
   `update.sh` creates `~/site` as `deploy` (Docker would create a missing mount source as root).
3. Run the *site* workflow once. It prints `site <sha> live`.
4. `docker compose up -d --force-recreate caddy` (§10). If Caddy refuses the file,
   `docker compose logs caddy` names the line. The new `Caddyfile` was never validated against a live
   Caddy before this step.
5. Check it:
   ```bash
   curl -sI https://confire.ai/ | grep -i -e '^HTTP' -e content-security -e cache-control   # 200, CSP, no-cache
   curl -sI https://confire.ai/es/nope/ | head -1                                           # 404 (the Spanish 404 page)
   curl -sI https://www.confire.ai/ | grep -i location                                      # https://confire.ai/
   ```
   Then send a test request from the form and check that it arrives in `DEMO_INBOX`.

### Shipping a change

Edit `apps/site`, check it locally (`bun run dev:site`, then `bun run build:site && bun run test:site`),
merge, and run the *site* workflow. A copy fix takes a few minutes and touches nothing else.

### Rolling back

The last five builds stay in `~/site/releases`, listed oldest first in `~/site/deploys`. Re-running the
workflow for an older commit switches straight back to its build. By hand, on the server:

```bash
cd ~/site && ln -sfn releases/<old sha> current.tmp && mv -T current.tmp current
```

### Once, at launch

- **Search engines:** verify `confire.ai` in Google Search Console and Bing Webmaster Tools with a DNS
  TXT record (§2's records page), then submit `https://confire.ai/sitemap-index.xml` in both.
  ChatGPT's search leans on Bing, so don't skip Bing.
- **Plausible:** add `confire.ai`, put its script URL in `apps/site/src/site.config.ts`
  (`plausibleScript`), and add a goal *Demo request*: a pageview of `/*thanks/`. If you proxy the
  script through Caddy instead, the CSP's `plausible.io` entries become `'self'`.
- **Ad pixels:** the Meta Pixel ID and the LinkedIn partner and conversion IDs also go in
  `site.config.ts`. Nothing loads until a visitor accepts.
- **Link previews:** paste `https://confire.ai/`, `/es/` and `/eu/` into LinkedIn Post Inspector and
  Meta Sharing Debugger before the first ad.
- **The release check, each time the page changes a lot:**
  `bunx lighthouse https://confire.ai/ --form-factor=mobile --only-categories=performance,accessibility,best-practices,seo`
  for `/`, `/es/` and `/eu/`. The bar is Performance ≥ 95, and 100 in the other three.
- **Still open before launch** (spec §15): the public contact address (`contactEmail` in
  `site.config.ts`; `confire.ai` has no MX yet), the legal notice's company data (each
  `[TO COMPLETE: …]` in `apps/site/src/content/legal/`), and the final copy, Basque reviewed by a
  native speaker.
