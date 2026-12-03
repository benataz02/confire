# One sales lifecycle and a CRM — design

Date: 2026-11-23; third draft 2026-11-29. Status: **phase 1 built 2026-11-30 (migration 0034); phase 2 built
2026-11-30 (migration 0035, "As built" at the end of §5.4)**. Research behind it:
`docs/superpowers/research/reports/AI prospecting enrichment and CRM 2026.md` (and its notes beside it).

History: the first two drafts put every configuration on a pipeline its workspace edits (phase 1, shipped
as migration 0030). On 2026-11-25 project folders were dropped before shipping; on 2026-11-29 the founder
took editable pipelines off configurations again (migration 0033). **This draft scopes the work to the
CRM**: configurations follow the lifecycle fixed in code that is already built (§5.2, recorded here, not
part of the work); editable pipelines exist for **deals only**; the CRM reads configurations and never
changes their tables, rules or screens.

## 1. Intent

The founder is starting sales: a handful of warm contacts from a consulting past and, mainly, **cold
calling** SME manufacturers that run SAP Business One — an estimated 350–700 accounts in Spain, a list
small enough to research one by one and too small to burn with volume. The sale is high-ticket and short:
a **demo on sample data**, then the prospect **accepts an offer** (which includes a paid pilot) or not.

The founder wants a light CRM with **AI prospecting**, **automatic enrichment** and a **full pipeline**,
first for Confire's own selling, later as a feature for tenants, who will use it both to **find new
customers** and to **follow up their quotations**. Deals move on **pipelines a workspace defines** on an
n8n-style canvas. Configurations do not: they keep their lifecycle fixed in code, moved by people and by
SAP and Beas documents (§5.2). A deal reaches its configurations through a link the CRM owns, and walks
their SAP and Beas documents read-only.

**Phases** (each ships on its own, in this order):
- **Phase 1 — the CRM core**: companies, people, deals on editable pipelines (the canvas), activities, the
  calling desk, permissions per channel, a workspace that runs without SAP (Confire's own), inbound demo
  requests (§5.3).
- **Phase 2 — AI prospecting**: list-building runs, a research agent with a source per claim, fit and
  intent, the review queue, AI after a call, on-demand enrichment (§5.4).

## 2. Goals, non-goals, anti-goals

**Goals**
- The founder sells from Confire's own workspace on the app — the same CRM tenants get.
- Deals move on a **pipeline** of their workspace. Admins define pipelines on a canvas: name steps, mark
  won/lost, set a stalled threshold and exit criteria. Staff see each pipeline as a list and as a board.
- A deal links the configurations made for it and shows their steps and SAP/Beas documents.
- A calling desk: today's calls ranked, one screen of brief per call, an outcome logged in seconds,
  the next step created from it, and "when to call again" handled by the CRM.
- AI builds account lists and researches each account with a **stored source for every claim**; a
  person accepts or rejects every proposed account; nothing ever contacts anyone on its own.
- Each contact records where it came from, how we know them, and what each channel may be used for.

**Non-goals (not now)**
- Editable lifecycles for configurations (§5.2 is fixed in code), a configuration on a deal pipeline, or a
  deal step that follows SAP documents.
- Sending email from Confire, sequences, mailbox or calendar sync (Gmail, Microsoft Graph). Follow-up
  email opens in the user's own mail client (§5.3).
- Telephony: a dialer, call recording, a 400-prefix number. Calls are `tel:` links and a logged outcome.
- Meeting recording or transcription. LinkedIn automation (ever — it breaks LinkedIn's terms; LinkedIn
  steps are human tasks). WhatsApp outreach (opt-in only by law and by Meta).
- Importing contacts (the founder adds the few warm ones by hand).
- Mirroring deals into SAP's own `SalesOpportunities`/`SalesStages`.
- Predictive scoring (no volume to train on), forecast categories, quotas, multi-currency deal values.
- A free-form graph where drawn lines decide which moves are allowed (the canvas draws an ordered chain).
- Drag and drop on the board. Moving a deal to another pipeline.
- A CRM inside the admin panel (§4). Scheduled runs (there is no job runner; runs start by hand).

**Anti-goals** (failures even if everything works)
- **A CRM change that alters a configuration**: its table, its lifecycle rules, its lists, pages,
  portal journey or notifications. The only shell change is `sapOptional` (§5.3).
- Anything reaching a prospect without a person pressing send or dialling.
- A tenant's companies or people reachable by another tenant; any contact pool across tenants (it would
  make Confire a controller — the position of the data brokers fined in 2024–2026).
- An AI-written fact stored without the page and the quote it came from.
- Cold email from a domain that carries quotations, invoices or notifications.
- Tests reaching Anthropic, TheirStack, BORME, an enrichment vendor, a SAP or Beas server, or any real
  endpoint.

## 3. Constraints

**Law (Spain first, then the EU)** — the report's §5; research, not legal advice.
- LSSI art. 21: unsolicited promotional email (or "equivalent electronic means") is banned without prior
  request/consent or an existing customer relationship — **business recipients included**, named or
  generic addresses alike. Germany is as strict; France allows job-relevant B2B email with a source line
  and an opt-out. The EDPB's final legitimate-interest guidelines (10 Nov 2026) confirm legitimate
  interest cannot override such a rule.
- A human sales call to a company may rest on legitimate interest after a documented balancing test and
  an exclusion-list (Lista Robinson) check (LGT art. 66.1.b, AEPD Circular 1/2023). Calls with no human
  likely need consent. Whether the 400-prefix rule for sales calls (Ley 10/2025, from Oct 2026) covers B2B
  is open (§9).
- GDPR art. 14: a person whose data we did not collect from them is told (who we are, the source, their
  rights) at the latest at first contact or within a month. The right to object to marketing is
  unconditional and covers every channel.
- AI Act art. 50(1) (since 2 Aug 2026) applies to an AI that talks directly to people; drafts a person
  reviews and sends fall outside it.
- Apollo's and People Data Labs' terms forbid reusing their data inside a product: tenants bring their
  own enrichment keys. When tenants use the CRM, Confire is their **processor**.

**Codebase**
- `lifecycle.ts` is the only writer of `configuration.step` and `configuration_event`. The CRM never
  imports its writers; deals get their own writer.
- SAP and Beas are read through the agent; `lineChain` (`doc-chain.ts`) walks a configuration's
  quotation lines forward (§5.2). The CRM reuses it read-only.
- There is **no job runner**: freshness is checked on read; background work starts from a request and is
  tracked by `notify.ts`' `background` (tests await it).
- Workspace setup sends an admin to pairing until a SAP connection exists (`sap.lobby`'s `needsAgent`).
- `ai_usage` is per tenant (`tenant_id` not null); `assertAssistant` gates the switch, the key and the
  monthly cap. `model.ts` is the one provider seam.
- UI5 Web Components for React 2.27 has **no graph or flow component** (Network Graph and Process Flow
  exist only in classic SAPUI5, which Confire does not load). UI5's own drag and drop (`movable`,
  `onMoveOver`/`onMove`) works only inside Table, List and Tree (`ParamsTab.tsx` uses it).
- `packages/db/src/schema/auth.ts` is generated: a column on Better Auth's tables needs
  `additionalFields`. A schema change ships as a migration. Type-checking is per project.

## 4. Approaches

**Where editable pipelines live** — the founder's call (2026-11-29): **deals only**. Configurations keep
a lifecycle fixed in code (§5.2). *Pipelines on configurations* (the shipped phase 1) needed fixed SAP
steps inside an editable list, client turns, an `editable` switch, a portal-default rule and a migration
of every configuration — most of the engine existed to keep a user's edit from breaking SAP sync or
portal rights. A deal has none of those, so its pipeline is a plain list of steps.

**The deal ↔ configuration link** — the founder's call: **on the CRM side** (`deal_configuration`). *A
base reference on the configuration* (`configuration.base_type/base_entry`, SAP-style) is a column on an
app table; the CRM would then change the app.

**The pipeline editor** — the founder asked for n8n-style; how is my call: **an ordered chain drawn as a
canvas from UI5 pieces and CSS**. *A free graph* (`@xyflow/react`) where lines decide the allowed moves
adds a dependency for moves that are free anyway (staff move a deal anywhere). *A table* (`EditGrid`) is
not what the founder wants.

**Where Confire's own CRM lives** — my call: **Confire's own workspace on the app**, a tenant like any
other that runs without SAP. *A CRM module mounted in the admin panel too* would need a second router
mount, a second auth context and a platform scope in every CRM table. The admin panel keeps operations
and billing.

**Deals in SAP** — my call: **not mirrored** into B1's `SalesOpportunities`. Postgres is the record of
the sale; SAP keeps its documents.

**Prospecting** — my call: **build the research on Claude's web search and web fetch**, buy only data.
*Renting Clay/Unify-style platforms*: per-action pricing on every run, their data terms, and nothing a
tenant could reuse. Research costs about $0.04–0.10 per company built in-house (report §1).

## 5. The design

### 5.1 Words

| Word | Meaning |
|---|---|
| **Configuration** | One configured product, internal or a client's request, on its lifecycle fixed in code (§5.2). App side; the CRM only reads it. |
| **Step** | A configuration's status (§5.2), or a deal's place on its pipeline (§5.3). |
| **Pipeline** | A deal's ordered list of steps; one jsonb document per pipeline, per workspace. Deals only. |
| **Deal** | A sales opportunity — company, people, activities, a pipeline, the configurations made for it. |
| **Company / person / activity** | The account, a contact, and a logged call/meeting/email/note/task/move. |
| **Run** | Phase 2: one AI list-building pass, proposing companies for review. |

The portal calls a client's request a **project** (its pages, `/projects/$id`, its mails, the `project.*`
notification types). The CRM does not use the word.

### 5.2 Configurations — the fixed lifecycle (built; not part of this work)

Shipped by migrations 0030 (renames, Beas steps, steps instead of statuses) and 0033 (no `pipeline`
table, no `pipeline_id`). Recorded here because the deal page reads it; the CRM changes none of it.

**Statuses** (`@confire/db/lifecycle`, pure; per status: turn, outcome, editable, fixed by SAP or Beas):

```
request:  draft(client) submitted(staff, not editable) in_review(staff) quoted[SAP, client's turn]
          accepted(staff) ordered[SAP] in_production[Beas] delivered[SAP] invoiced[SAP]
          reclamation[Beas] declined(lost)
internal: draft(staff) quoted[SAP] ordered[SAP] in_production[Beas] delivered[SAP] invoiced[SAP]
          reclamation[Beas] lost(lost)
```

**Moves** (`TRANSITIONS`): staff from any non-fixed status or `quoted` to any other non-fixed status;
a client submits, withdraws its submit while nothing has happened since, and accepts (final) or
declines a quote. Fixed statuses are entered only by `enterFixed`, forward only. Editing: non-fixed,
editable, before `quoted`, the actor's turn. `lifecycle.ts` writes; `lifecycle-sql.ts` mirrors the rules
in SQL for lists.

**Fixed statuses follow documents per quotation line** (`lineChain`, `advanceSapSteps`):

```
configuration           ← Quotations/DocumentLines.U_CF_Config
quotation line          ← Orders/DocumentLines         BaseType 23, BaseEntry, BaseLine
order line              ← WorkorderPos (Beas)          BaseType 'K', BaseDocEntry = the order's DocNum,
                                                       BaseLineNumber2 = its LineNum
order line              ← DeliveryNotes/DocumentLines  BaseType 17, BaseEntry, BaseLine
order or delivery line  ← Invoices/DocumentLines       BaseType 17 or 15, BaseEntry, BaseLine
order line              ← Reclamation (Beas)           baseObjType 'O', baseDocEntry, baseLineNum;
                                                       open while finishDate is empty
```

`reclamation` is an overlay: on while an open reclamation hangs off one of the configuration's order
lines, back to the furthest other fixed status when none is. Beas statuses are inert without
`sap_connection.beas` (written from the agent's `/health`). Configurations with a quotation are walked
for 12 months after their last fixed step, and while on `reclamation`.

### 5.3 Phase 1 — the CRM core

**A workspace without SAP.** A per-workspace `sapOptional` flag, set only by an operator on the admin
panel's workspace page. With it, `sap.lobby` does not send admins to pairing, the B1 pages and the
model builder leave the side navigation, and quoting is unavailable. Confire's own workspace is the
first. This and a **CRM** entry in the side navigation are the only changes to the app's shell.

**Who gets the CRM** (the founder, 2026-11-29; superseded 2026-12-03: the CRM is an add-on of the licensing
spec, and leads land in the workspace an operator marks as Confire's sales workspace — no env): **Confire's workspace now, every tenant later.** It is
built as a tenant feature from the start (every table per tenant, nothing Confire-specific in code), and
switched on for one workspace: the one `SALES_WORKSPACE` names (the env the demo form already uses).
`crmProcedure` (= `userProcedure` + the tenant is that workspace; `adminProcedure` likewise for
pipelines) guards every CRM procedure, and the side navigation shows **CRM** only there. Elsewhere the
seeded pipeline exists but nothing reads it. `// ponytail:` one workspace by env; opening it to tenants is
a per-workspace operator switch on the admin panel (beside `sapOptional`) replacing the env check, plus
the processor terms (§3) in their contract.

**Data** (all per tenant; staff-only — no portal reader; no column on an existing table):

```
pipeline           id, tenant_id, name, steps jsonb (DealStep[]), is_default boolean
                   (unique per tenant where true), updated_at
company            id, tenant_id, name, card_code null (unique per tenant where not null),
                   domain (unique per tenant where not null: the dedupe key), website, phone (switchboard),
                   country (ISO), region, cnae, employees (band), facts jsonb, owner_id,
                   recontact_at, exclusion_checked_at (switchboard), created_at, updated_at
person             id, tenant_id, company_id, name, title, email, phone, linkedin_url, how_we_know,
                   source jsonb {kind: manual|vendor|portal|demo_form, ref, at},
                   channels jsonb {email?, phone?, whatsapp?: Permission}, notice_sent_at, objected_at,
                   exclusion_checked_at (direct phone), created_at
deal               id, tenant_id, pipeline_id, step, step_at, name, company_id, person_id null,
                   assignee_id, value numeric null, created_by, created_at, updated_at
deal_configuration tenant_id, deal_id, configuration_id (unique: made for one deal),
                   on delete cascade both ways
activity           id, tenant_id, company_id, person_id, deal_id, kind (call|meeting|email|note|task|move),
                   outcome (no_answer|call_back|not_interested|meeting_booked|wrong_person|connected),
                   note, payload jsonb (a move's {from, to}), due_at, done_at, user_id, created_at
```

`Permission = { state: "allowed" | "objected", basis: "consent" | "customer" | "legitimate_interest",
evidence, at, by }`. A **fact** is `{ value | "unknown", source: { url, quote, fetchedAt, model } |
{ by: userId } }` — the configurator's per-field provenance (`ValueSource`) extended to the web.
A task is an activity with `due_at` and no `done_at`; a company's next step is its earliest open task.

**Deal pipelines.**

```ts
type DealStep = {
  key: string;                         // stable, generated on add
  label?: string;                      // absent = translated by key (seeded steps)
  outcome?: "open" | "won" | "lost";   // default open
  stallDays?: number;                  // flag a deal sitting here longer
  criteria?: string[];                 // "passed when", shown on the board and the deal's page
};
```

- **Valid** (`pipelineProblems(steps)`, pure, one refusal naming every problem, the gate on save —
  `checkModel`'s pattern): keys unique; the first step open; at least one won and one lost step; labels
  1–60 chars; `stallDays` a positive integer.
- **In use** (`pipelines.ts`, with the deal counts per step): a step deals sit on may not be removed;
  everything else applies to them at once.
- **Moves**: staff move a deal to any step of its pipeline, forward or back. No turns, no fixed steps: a
  deal's step never follows its configurations; staff move it to Won.
- **Seeded** for every workspace (`afterCreateOrganization`, beside `seedViews`; the migration seeds
  existing ones), the default:

```
New customers
 Demo booked      open
 Demo held        open · stalled after 50 days
 Offer sent       open · stalled after 50 days
 Won              won
 Lost             lost
```

**Writers** (both processes may import them; none imports `lifecycle.ts`' writers):
- `pipelines.ts`: the only writer of `pipeline` (save with `pipelineProblems`, the in-use check, the
  default), admins only.
- `deals.ts`: the only writer of `deal`, `deal_configuration` and move activities. `moveDeal` locks the
  row, writes step + `step_at` and a `move` activity in one transaction. `linkConfiguration` refuses a
  configuration of another tenant. *New configuration* on a deal's page calls the existing
  `createConfiguration` (internal lifecycle, the deal company's CardCode once it is a SAP business
  partner) and links it in the same request.
- `crm.ts`: companies, people, activities, permissions.

**The deal's configurations** are read, never written: through `deal_configuration`, their step (§5.2)
and their SAP and Beas documents (`lineChain`, as the timeline reads them).

**Channel rules** (`channelRule(country, channel, person)`, pure, a table in code, tested): Spain and
Germany email → needs a recorded permission (consent or customer); France email → allowed when
job-relevant, with the source line and an opt-out in the draft; any other country → needs permission
(strict by default); phone → allowed once the exclusion-list check of **the number being called** is
recorded (a person ticks it, with the date — no integration; the switchboard's on the company, a direct
number's on the person); LinkedIn → always a human task; WhatsApp → needs consent. An objection anywhere
sets `objected_at`: every channel closes at once and for good. The UI disables what a rule refuses and
says why.

**Calling desk** (`/crm/desk`): today's calls — open call tasks due by today, then companies never
contacted, by date added (phase 2 ranks by fit and intent). One row opens the brief: facts with their ✦
source marks, people, last activities, the switchboard as a `tel:` link. Logging is one click plus an
optional note, and the outcome sets the next step:

| Outcome | Next step |
|---|---|
| No answer | call again in 2 working days |
| Call back | a call task on the date given |
| Not interested | company parked, `recontact_at` in 6 months (editable) |
| Wrong person | a note of who to ask for; call again tomorrow |
| Meeting booked | a deal on the default pipeline's first step, the person attached, the date as a task |

On a first contact the desk asks for the art. 14 notice (a per-language template naming the source) and
records `notice_sent_at`. "They asked for information by email" on a logged call records an email
permission (basis consent, the call as evidence). **Follow-up email** opens the user's mail client
(`mailto:` with subject and body) and logs an `email` activity — Confire sends nothing.

**Screens** (all under `/crm`): a ListReport each for companies (views All, Mine, Parked, Due today),
people and deals (All, Mine, Stalled; a **List | Board** toggle, the board one pipeline as columns with a
*Move to* menu per card — the configurations board's pattern); an `ObjectPage` per company (facts, people,
activities timeline, deals, permissions) and per deal (step and criteria, activities, its configurations
and their documents). **Stalled** is computed on read (`step_at` + the step's `stallDays` < now).

**CRM → Pipelines** (`/crm/pipelines`, admins): a list (Name, Default, Steps, Deals on it; *New
pipeline*; *Delete* refused while a deal uses it), each pipeline an `ObjectPage` with an explicit Save
(`useObjectRecord`) whose one section is the canvas:

```
Pipeline: New customers   [✓ Default]                                    [Save] [Cancel]
┌──────────────────────────────────────────────────────────┬───────────────────────────┐
│ · · · · · · · · · · · · · · · · · · · · · · · · · · · · ·│ Demo held               ✕ │
│ ╭──────────╮   ╭──────────╮   ╭──────────╮   ╭───────╮    │ Name     [Demo held    ]  │
│ │Demo book.│─+─│Demo held │─+─│Offer sent│─+─│✓ Won  │    │ Outcome  [Open ▾]         │
│ │          │   │ ⏱ 50 d   │   │ ⏱ 50 d   │   │       │    │ Stalled  [ 50 ] days      │
│ ╰────┬─────╯   ╰──────────╯   ╰──────────╯   ╰───────╯    │ Passed when               │
│      ┊ from any step                                      │  [Pain confirmed ×]       │
│ ╭────┴─────╮                                              │                           │
│ │✕ Lost    │                                              │ [◀ Move] [Move ▶] [Delete]│
│ ╰──────────╯ · · · · · · · · · · · · · · · · · · · · · · ·│                           │
└──────────────────────────────────────────────────────────┴───────────────────────────┘
```

Built from UI5 pieces and CSS — no new dependency:
- **Canvas**: a scrollable `div` on n8n's dotted ground (a `radial-gradient` of a Horizon colour). The
  layout is computed from the step list; no position is stored. Open and won steps run left to right;
  lost steps sit under the start, joined by a dashed line marked "from any step".
- **Node**: a `Card` with a `CardHeader` — the label as title, an `Icon` for open/won/lost, a `Tag` for
  "stalled after", a "…" `Button` opening a `Menu` (Move left, Move right, Delete). Selected and
  problem nodes are outlined in Horizon's selection and error colours.
- **Lines**: one `<svg>` under the nodes, paths from the nodes' boxes (`ResizeObserver`), Horizon's
  border colour, an arrowhead `marker`, dashed for the lost exits.
- **"+" on each line**: a small round `Button` (icon `add`) opening a `Menu`: Step, Won, Lost.
- **Node settings**: a side column (`FlexibleColumnLayout`, two columns) with a `Form`: `Input` (name),
  `Select` (Open | Won | Lost), `StepInput` (stalled after, days; empty = never), `MultiInput` with
  tokens (passed when). A seeded step's name field shows its translated name until the admin types one.
- **Reordering**: native HTML5 drag (UI5's `movable` works only inside Table, List and Tree); keyboard:
  the nodes are a `role="list"`, arrow keys move focus, Alt+←/→ moves the node, Enter opens its
  settings, Delete removes it.
- **Problems**: `pipelineProblems` is the record's `validate` (fields as `<stepKey>:<field>`), shown by
  `PageMessages`.

**Labels.** Seeded steps carry no `label` and are translated by key; a step an admin names carries its
text, one language for everyone. `ponytail:` per-language labels when a tenant asks.

**Inbound demo requests**: `demo-request.ts` keeps awaiting its mail and also writes, in the sales
workspace named by `SALES_WORKSPACE` (a slug, server env), the company, the person (an email
permission, basis consent, the form as evidence) and a call task due now. This retires the file's
`ponytail: no table` comment. `// ponytail:` one fixed sales workspace by env; a setting if another
tenant ever needs its own site form.

**Tests.** Pure: `pipelineProblems`, the in-use check, `channelRule`, the desk's outcome → next step,
stalled. Integration: `moveDeal` (a move activity per move), `linkConfiguration` (another tenant's
configuration refused; deleting either side drops the link), the deal page's documents from `lineChain`
against the test agent, demo-request rows, the tenant boundary on every CRM table, `crmProcedure` refusing any workspace but `SALES_WORKSPACE`,
`sapOptional` (no
pairing redirect). **The existing configuration, lifecycle, portal and document-mail suites run
unchanged** — the check that the app was not touched.

### 5.4 Phase 2 — AI prospecting and enrichment

**Data added**: `company` + `fit jsonb`, `signals jsonb`, `state` ("active" | "proposed" | "rejected",
default active), `reject_reason`, `run_id`; `person.source.kind` + `run`; `crm_settings` (tenant_id, doc
jsonb: ICP rules, rubric, provider keys encrypted, monthly budget); `prospect_run`.

**Runs** (`prospect_run`: id, tenant_id, brief, filters jsonb, status, found, cost_usd, error,
created_by, created_at, finished_at). Started by hand (Companies → *Find companies*: a brief such as
"metal fabricators in Gipuzkoa and Navarra on SAP B1", plus filters); work runs in `background`. Sources,
each a small module behind one interface: **TheirStack** (companies by technology and country,
`THEIRSTACK_API_KEY`; SAP B1 users found from job posts), **web search** (Claude), and **BORME** (free
daily registry API: appointments and other acts, used as intent signals). New companies are deduped by
domain against every company of the tenant (any state) and land as `state = proposed` with the run's id.

**Research** (one bounded agent call per proposed company, `research.ts`): `model.ts`'s adapter on
`ASSISTANT_MODEL` with Claude's server tools **web search** and **web fetch** (`max_uses` caps), told
to fill the workspace's rubric (`crm_settings`: e.g. makes configure-/engineer-to-order products?
runs SAP B1? has a configurator or quote form? hiring estimators?) as structured output: per key a value
or `unknown`, a URL and a verbatim quote. **The server keeps a fact only if its quote appears in a page
fetched in that run**; otherwise the key is `unknown`. No write tools; a page's text is data, never an
instruction. Each call is an `ai_usage` row (new kind `research`, the run's creator, search fees
added at the published price) and `assertAssistant` applies, so the monthly cap covers it.

**Fit and intent**, shown apart, never as one bare number: fit = the fixed rules (country/region,
employee band, CNAE list, SAP B1 evidence) plus the rubric answers, each reason linked to its fact;
intent = dated signals (estimator job posts, a BORME appointment, an inbound request, B1 10.0's end of
maintenance on 31 Dec 2028 for a B1 user). The desk ranks by both.

**Review queue** = a *To review* view on companies: accept (→ active, appears on the desk) or reject
with a reason (not a manufacturer, too small, too big, not on B1, competitor, other). The last rejections
with their reasons ride the next runs' research prompt as examples, which is how the rubric learns.

**Who to call**: the research returns roles and names the company publishes (team pages); a named
person's direct number is fetched **only on request** (*Find direct phone*) from the tenant's own
enrichment provider key, cost logged on the person's `source`. The CRM ships with one provider adapter:
phase 2 starts with a paid test of two providers on about 100 real Spanish manufacturing contacts
(FullEnrich — waterfall, mobiles, pay on success — as the default candidate), and the adapter is written
for the winner (§8).

**AI after a call or demo**: *Fill from notes* on an activity proposes updates — next step and date,
the person's role, the deal's problem / who decides / timeline, an email permission if the note says so
— shown before → after, applied on Accept (the B1WriteCard pattern, outside the chat). *Draft follow-up*
writes the email in the person's language from the note, into the `mailto:` link.

**As built (2026-11-30)** — the calls the design left open, and where the build went past it:
- *Research, cheap first* (replaces "one bounded agent call per company", which cost up to $5 a run on
  Sonnet): a run researches only when its *Research each company now* box is ticked (`filters.research`,
  off by default); otherwise its proposals arrive unresearched and a person presses *Research* (R) on the
  ones worth it in To review or on the company's page. Research fetches the company's own site in code
  (`prospect.ts` `sitePages`: the home page and up to 4 same-site about/contact/team/jobs/products links,
  `research.ts` `pageText` / `siteLinks`, 15,000 characters a page) and reads it in **one call on
  `ASSISTANT_INTAKE_MODEL` with no tools** (`readSite`). A person's *Research* then runs web search and
  fetch (`searchWeb`, 3 searches and 4 fetches, same model) only for the rubric questions the site left
  unknown; the site's answers win (`mergeResearch`). A run's company whose site does not answer stays
  unresearched. With neither research nor the web source, a run makes no model call (no `assertAssistant`).
  `// ponytail:` the Batch API (half price) was weighed and left out: at about $0.003 a company it saves
  cents a run for a migration, a resume-on-read and results hours late.
- *Web tools* (§7): the basic `web_search_20250305` / `web_fetch_20250910` through the installed adapter
  (`model.ts` `webTools`; 3 searches and 4 fetches for a person's research, 5 searches per list). Kept on
  purpose: web fetch then returns a page's whole text, which the quote check reads (`fetchedPages`
  collects it off the stream); the dynamic-filtering variants may hand the model less than the page. A
  PDF page is skipped.
- *The check* (`research.ts` `verify`, `@confire/db/crm` `pageOfQuote`): case, spaces, quote marks and
  dashes folded; a quote under 8 characters proves nothing; one cited on the wrong page is re-pointed to
  the fetched page that holds it. An unknown is an absent fact. A person is kept when their quote names
  them; the switchboard when its quote has the number's digits, and it fills an empty `phone` only.
  Research replaces a company's web facts; a fact a person typed stays.
- *BORME*: the BOE open-data summary per day, section A's per-province XML (`url_xml`; no PDF parsing),
  the last 30 days in the run's provinces (a filter on the run), matched by name with the legal form
  folded away (`companyKey`). Every act becomes a dated signal.
- *TheirStack*: `POST /v1/companies/search`, technology `sap-business-one`, the run's country and size,
  the workspace's known domains excluded (credits are charged per company); its date of the last B1 job
  post is a `theirstack` signal, which is B1 evidence for fit. ~$0.10 per company is added to the run's cost.
- *Fit* stores `{score, of, reasons}`; the score only orders the desk and the review queue (the list
  shows "Rules met: n"); a rule the ICP leaves empty is no reason. Intent adds B1 10.0's end of
  maintenance (31 Dec 2028) on read for a B1 user, and a demo request adds an `inbound` signal (and makes a
  proposed or rejected company active).
- *Review queue*: `/crm/review`, the desk's shape — proposals by fit beside the one in hand; A accepts,
  1–6 reject with a reason (and an optional note). Companies' views All/Mine/Parked/Due show active ones;
  To review and Rejected are views too. CRM → Runs lists runs; Settings → CRM (admins, a tab of the app's Settings) holds the ICP,
  the rubric, the budget and the keys (`encryptSecret`, answered only as set / not set).
- *Budget*: `crm_settings.budgetUsd` against this month's `ai_usage` of kind `research`; the assistant's
  switch, key and cap (`assertAssistant`) apply before every call. Search fees are metered for every model
  call at $10 per 1,000 (`usage.ts` `WEB_SEARCH_USD`). One run at a time per workspace; a run still
  `running` after an hour is shown failed (its process died).
- *Find direct phone*: FullEnrich v2 bulk enrich with `contact.phones`, polled in `background` (10 s, 5
  minutes); the state and credits on `person.source.lookup`; a number found is unchecked against the
  exclusion list. `// ponytail:` the paid two-provider test (§9) may replace this adapter.
- *After a call* run on `ASSISTANT_INTAKE_MODEL` (kind `notes`). Fill from notes proposes; the page
  applies what the user ticks through the ordinary procedures. Its deal fields live in a new
  `deal.qualification` jsonb (problem, who decides, timeline) — a CRM table, so no app table changes.
  Draft follow-up writes in the language of the company's country and, for France, ends with the source
  line and opt-out; it opens in the user's mail client.
- Tests reach nothing: `THEIRSTACK_API_KEY` is dropped in the preload, and `prospect.ts`' `net` refuses
  any request under `bun test` without `useTestNet`.

### 5.5 Security and privacy

- Tenant boundary unchanged: every new table carries `tenant_id`; procedures are `crmProcedure` (staff of
  the CRM workspace), pipelines and `crm_settings` its admin variant; the portal reads nothing of the CRM
  tables. While only Confire's workspace has it, Confire is the controller of its own prospects' data.
- `deal_configuration` links only configurations of the deal's tenant; a deal page reads them under the
  staff rules (`internalVisible`: never a client's private draft).
- Confire is the processor for tenants; no table, cache or prompt mixes two tenants' companies.
- Provider keys are `encryptSecret`ed and never answered; tests drop `THEIRSTACK_API_KEY` and every
  provider key in `scripts/test-preload.ts`, as they drop the others.
- Nothing sends: no mailer, no dialer, no LinkedIn or WhatsApp call exists in the CRM.
- The research agent has only web search and fetch, reads only public pages, and its output is checked
  against what it fetched.

## 6. Order of work

Phase 1 ships behind one migration (the CRM tables, the seeded pipeline): `sapOptional` first (Confire's
workspace must open without SAP), then companies, people, activities and the desk, then deals, pipelines,
the board and the canvas, then demo requests. Phase 2 adds the AI; its spend starts only when the
founder runs a list.

## 7. Left to the builder

- The canvas's geometry, icons, CSS and spacing; the board's layout component; the `Move to` menu's
  wording; the reasons list's exact codes.
- Whether `web_search_20260209`/`web_fetch_20260209` pass through `@tanstack/ai-anthropic` (the
  installed 1.0.0 names `web_search_20250305`/`web_fetch_20250910`); if not, the research call uses the
  older variants or the provider-tool escape hatch the adapter has — never a second provider seam.
- Where `sapOptional` lives (`organization.metadata` through Better Auth, or a Confire-owned settings
  row) — whichever needs no generated-schema change.

## 8. Calls made in this design (the founder's to check)

- Editable pipelines are for deals only; configurations stay on the lifecycle fixed in code.
- The deal ↔ configuration link lives on the CRM side (`deal_configuration`); a configuration belongs to
  at most one deal.
- A deal's step never follows its configurations; staff move it to Won.
- Deal pipelines need a won and a lost step; a step deals sit on cannot be removed.
- The canvas draws an ordered chain; its lines do not decide which moves are allowed.
- The seeded *New customers* pipeline and its 50-day stall flag.
- Pipelines are edited under CRM → Pipelines, not Settings.
- Seeded steps stay translated by key; a step an admin names is one text for every language.
- A deal's moves are activities; deals get their own writer (`deals.ts`), not `lifecycle.ts`.
- Confire's own selling happens in its own workspace on the app; the admin panel gets no CRM.
- ~~The CRM is switched on by `SALES_WORKSPACE` for one workspace~~: done 2026-12-03, the CRM is a license add-on.
- No mirroring to SAP's Sales Opportunities.
- Follow-up email via `mailto:`; no sending infrastructure. Runs start by hand; no schedule.
- Research on `ASSISTANT_INTAKE_MODEL` (the light model, through the project's model seam), the
  company's own site first and the web only on a person's request, metered and capped like the assistant.
- The exclusion-list check is a dated tick per number, not an integration.

## 9. The founder's tasks (not code)

- A Spanish lawyer on three points: whether LSSI art. 21 covers named professional addresses in pure B2B;
  whether a promotional LinkedIn message counts as an electronic communication there; whether the
  400-prefix rule for sales calls applies to calls to businesses.
- The balancing test (legitimate interest) for calling, written once; the art. 14 notice text in es/eu/en.
- Access to the Lista Robinson consultation service as an advertiser (the check phase 1 records by hand).
- A TheirStack account (from $49/month) when phase 2 starts, and the paid two-provider enrichment test.

## 10. Open questions (the founder's)

None. _(Answered 2026-11-29: the CRM is for Confire's workspace now, every tenant later — §5.3.)_

## Sources

The research report and its notes (`docs/superpowers/research/`), which cite every legal, pricing and
market figure used here. Beas's entities: the cached metadata of hera's company (`sap_cache`
`beas_schemas`, read 2026-11-23); the work-order mapping: the founder, 2026-11-25 (`doc-chain.ts`).
