# One sales lifecycle and a CRM — design

Date: 2026-11-23. Status: **draft for the founder's review** (second draft: a configuration carries its
own step, a project is a folder, records link the way SAP documents do). Research behind it:
`docs/superpowers/research/reports/AI prospecting enrichment and CRM 2026.md` (and its notes beside it).

> **2026-11-25: project folders removed** before phase 1 shipped — no `project` table, no
> `configuration.project_id`, no Projects page or *Add to project*. What this spec says about folders
> (§5.1, §5.5, §5.6) is not built.
>
> **2026-11-29: configurable pipelines removed** — configurations follow a lifecycle fixed in code
> (`2026-11-29-hardcoded-lifecycle-design.md`): no `pipeline` table, no Settings → Pipelines canvas, no
> `configuration.pipeline_id`, no stalled flag. Pipelines a workspace defines return with the CRM
> (phase 2, deals), designed afresh.

## 1. Intent

The founder is starting sales: a handful of warm contacts from a consulting past and, mainly, **cold
calling** SME manufacturers that run SAP Business One — an estimated 350–700 accounts in Spain, a list
small enough to research one by one and too small to burn with volume. The sale is high-ticket and short:
a **demo on sample data**, then the prospect **accepts an offer** (which includes a paid pilot) or not.

The founder wants a light CRM with **AI prospecting**, **automatic enrichment** and a **full pipeline**,
first for Confire's own selling, later as a feature for tenants, who will use it both to **find new
customers** and to **follow up their quotations**. And one more thing, which reshapes the work: **one
pipeline machinery for everything that moves** — an internal configuration and a client's portal request
(phase 1), a CRM deal (phase 2) — each on a pipeline its workspace defines. **Steps tied to SAP or Beas
documents are fixed; every other step is defined per workspace**, on an n8n-style canvas, by tenants and
by Confire alike.

**A configuration stands on its own.** Many never need anything around them; a **project** only groups
configurations, like a folder, and has no lifecycle of its own. Records are linked **the way SAP links
documents** — each one names the record it came from (SAP's BaseType/BaseEntry/BaseLine) — so no id has
to travel across the whole lifecycle: the trace is walked hop by hop. With **Beas**, a configuration also
passes **In production** (a Beas work order on its order line) and can enter **Reclamation** (a Beas
reclamation on its delivery or invoice line). A big-bang refactor is acceptable; the aim is **less code
and simplicity**.

**Phases** (each ships on its own, in this order):
- **Phase 1 — pipelines on configurations**: pipelines with custom and fixed steps (Beas's two
  included), one writer of steps, the board, Settings → Pipelines as a canvas, project folders, the
  renames and the migration (§5.1–§5.8).
- **Phase 2 — the CRM core**: companies, people, deals, activities, the calling desk, permissions per
  channel, a workspace that runs without SAP (Confire's own), inbound demo requests (§5.9).
- **Phase 3 — AI prospecting**: list-building runs, a research agent with a source per claim, fit and
  intent, the review queue, AI after a call, on-demand enrichment (§5.10).

## 2. Goals, non-goals, anti-goals

**Goals**
- Every configuration — internal or a client's request — moves on one **pipeline** of its workspace.
  One module writes steps. Staff see each pipeline as a list and as a board.
- A configuration needs no project. A **project** groups configurations (a name, an optional customer).
- Every hop between records is a **base reference**, as in SAP: a quotation line names its configuration
  (`U_CF_Config`), SAP's lines name theirs (BaseType/BaseEntry/BaseLine), Beas's work orders and
  reclamations name the order, delivery or invoice line they came from, and (phase 2) a configuration
  names the deal it was made for.
- Admins define pipelines on a canvas: name custom steps, say whose turn each is, mark won/lost, set a
  stalled threshold and exit criteria; place the fixed SAP and Beas steps but never rename, reorder or
  enter them by hand.
- With Beas, In production and Reclamation follow Beas documents as the SAP steps follow SAP's.
- The founder sells from Confire's own workspace on the app — the same CRM tenants get.
- A calling desk: today's calls ranked, one screen of brief per call, an outcome logged in seconds,
  the next step created from it, and "when to call again" handled by the CRM.
- AI builds account lists and researches each account with a **stored source for every claim**; a
  person accepts or rejects every proposed account; nothing ever contacts anyone on its own.
- Each contact records where it came from, how we know them, and what each channel may be used for.

**Non-goals (not now)**
- Sending email from Confire, sequences, mailbox or calendar sync (Gmail, Microsoft Graph). Follow-up
  email opens in the user's own mail client (§5.9).
- Telephony: a dialer, call recording, a 400-prefix number. Calls are `tel:` links and a logged outcome.
- Meeting recording or transcription. LinkedIn automation (ever — it breaks LinkedIn's terms; LinkedIn
  steps are human tasks). WhatsApp outreach (opt-in only by law and by Meta).
- Importing contacts (the founder adds the few warm ones by hand).
- Mirroring deals into SAP's own `SalesOpportunities`/`SalesStages`.
- Predictive scoring (no volume to train on), forecast categories, quotas, multi-currency deal values.
- Reclamations without Beas (B1's own return requests, returns and credit notes).
- A step, events, files or a timeline on a project — it is a folder. Projects in the portal.
- Several configurations per request **in the portal** (it keeps one per request).
- A free-form graph where drawn lines decide which moves are allowed (the canvas draws an ordered chain).
- Drag and drop on the board. Moving a configuration to another pipeline.
- A CRM inside the admin panel (§4). Scheduled runs (there is no job runner; runs start by hand).

**Anti-goals** (failures even if everything works)
- Anything reaching a prospect without a person pressing send or dialling.
- A step a user can define that breaks SAP sync or portal permissions: fixed steps move only with their
  documents; editing rights come from whose turn it is, nothing else.
- A Beas step reached by anything but a Beas document, or shown in a workspace without Beas.
- A tenant's companies or people reachable by another tenant; any contact pool across tenants (it would
  make Confire a controller — the position of the data brokers fined in 2024–2026).
- An AI-written fact stored without the page and the quote it came from.
- Cold email from a domain that carries quotations, invoices or notifications.
- Any existing configuration losing a status, an event, a file or a link in the migration.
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
  is open (§10).
- GDPR art. 14: a person whose data we did not collect from them is told (who we are, the source, their
  rights) at the latest at first contact or within a month. The right to object to marketing is
  unconditional and covers every channel.
- AI Act art. 50(1) (since 2 Aug 2026) applies to an AI that talks directly to people; drafts a person
  reviews and sends fall outside it.
- Apollo's and People Data Labs' terms forbid reusing their data inside a product: tenants bring their
  own enrichment keys. When tenants use the CRM, Confire is their **processor**.

**Codebase**
- `project-lifecycle.ts` is today the only writer of `config_project.status` and of
  `config_project_event`; both processes import it. That rule survives, retargeted to the step (§5.6).
- The portal fence is (tenant, CardCode) on every read and write; an internal read never sees a client's
  private draft (`internalVisible`).
- SAP is read through the agent; the SAP cache is the only place SAP data is kept. SAP progress is
  already followed **per line**: `lineChain` (`doc-chain.ts`) reads a quotation's lines (each names its
  configuration in `U_CF_Config`) and walks Orders → DeliveryNotes → Invoices by BaseType/BaseEntry/
  BaseLine, crediting each line only through a line already credited; `advanceSapSteps` moves the status
  forward only. Several configurations can share one quotation (spec 2026-11-16), each following its own
  lines.
- Beas is the same agent with another service (`/beas/request`, `Connector.beas`); an agent without Beas
  answers 503. Whether an agent has Beas is in its `/health` (`services.beas`), which `agentStatus`
  reads but does not store. Beas's Service Layer wants an `$orderby` whenever `$top`/`$skip` is sent
  (`query.ts`).
- Beas's metadata (hera's company, the cached `beas_schemas`): `WorkorderPos` has `DocEntry`,
  `LineNumber`, `BaseType` (1 char), `BaseDocEntry`, `BaseLineNumber`, `BaseLineNumber2`, `Closed`; `Workorder` has
  `DocEntry`, `DocNum`, `DocDate`, `CardCode`, `WorkorderStatus`, `Closed`; `Reclamation` has `id`,
  `documentNo`, `status` (an integer), `baseObjType`, `baseDocEntry`, `baseLineNum`, `cardCode`,
  `reclamationDate`, `finishDate`.
- There is **no job runner**: freshness is checked on read; background work starts from a request and is
  tracked by `notify.ts`' `background` (tests await it). Steps move when a page reads SAP.
- Workspace setup sends an admin to pairing until a SAP connection exists (`sap.lobby`'s `needsAgent`).
- `ai_usage` is per tenant (`tenant_id` not null); `assertAssistant` gates the switch, the key and the
  monthly cap. `model.ts` is the one provider seam.
- UI5 Web Components for React 2.27 (217 components) has **no graph or flow component** (Network Graph
  and Process Flow exist only in classic SAPUI5, which Confire does not load). UI5's own drag and drop
  (`movable`, `onMoveOver`/`onMove`) works only inside Table, List and Tree (`ParamsTab.tsx` uses it).
- `packages/db/src/schema/auth.ts` is generated: a column on Better Auth's tables needs
  `additionalFields`. A schema change ships as a migration; `drizzle-kit generate` asks whether a
  changed table is a rename (answer rename; the deploy's `migrate` never prompts). Type-checking is per
  project.

## 4. Approaches

**What moves through a pipeline** — chosen by the founder: **the configuration**, with projects as plain
folders and records linked by base references.
- *A project above its configurations* (first draft): one project row carries the step, every
  configuration belongs to one. Dropped: it forces a project on every configuration.
- *A hidden, nameless project behind each lone configuration*: one lifecycle table still, but every
  configuration has a project row and "no name means alone" is a rule to remember. Dropped.
- *The step on whatever is on top* (a lone configuration's own, else its project's): every list, the
  board and the SAP steps read two shapes. Dropped.
- Chosen: each record that moves carries its own pipeline and step — a configuration now, a deal in
  phase 2 — and names the record it came from, as SAP documents do. Nothing travels the whole way.

**The pipeline editor** — the founder asked for n8n-style; how is my call: **an ordered chain drawn as a
canvas from UI5 pieces and CSS**. *A free graph* (`@xyflow/react`, what Vue Flow is to n8n) where lines
decide the allowed moves would rewrite §5.4's rules and add a dependency. *A table* (`EditGrid`, the
first draft) is not what the founder wants.

**Where Confire's own CRM lives** — my call: **Confire's own workspace on the app**, a tenant like any
other that runs without SAP. *A CRM module mounted in the admin panel too* would need a second router
mount, a second auth context and a platform scope in every CRM table — the opposite of less code. The
admin panel keeps operations and billing.

**Deals in SAP** — my call: **not mirrored** into B1's `SalesOpportunities`. Postgres is the record of
the sale; SAP keeps its documents, which the fixed steps follow.

**Prospecting** — my call: **build the research on Claude's web search and web fetch**, buy only data.
*Renting Clay/Unify-style platforms*: per-action pricing on every run, their data terms, and nothing a
tenant could reuse. Research costs about $0.04–0.10 per company built in-house (report §1).

## 5. The design

### 5.1 Words

| Word | Meaning |
|---|---|
| **Configuration** | One configured product — a model, its entries, candidates, selection — internal or a client's request. Has one pipeline and one current step. Today's `config_project`, renamed `configuration`. |
| **Project** | A folder: a name, an optional customer, the configurations put in it. No step, no events, no files. |
| **Pipeline** | An ordered list of steps; one jsonb document per pipeline, per workspace. |
| **Fixed step** | A step tied to a SAP or Beas document, from a catalog in code. Entered only by that document. |
| **Custom step** | A step a workspace defines: name, turn, outcome, stalled threshold, exit criteria. |
| **Turn** | Whose move a custom step is: `staff` or `client`. Decides who may edit the configuration. |
| **Base** | The record another came from (SAP's BaseType/BaseEntry/BaseLine). The trace walks bases forward. |
| **Deal** | Phase 2: a sales opportunity — company, people, activities, a pipeline of its own. A configuration made for it names it as its base. |
| **Company / person / activity** | Phase 2: the account, a contact, and a logged call/meeting/email/note/task. |
| **Run** | Phase 3: one AI list-building pass, proposing companies for review. |

The portal keeps calling a client's request a **project** — its pages, `/projects/$id`, its mails and the
`project.*` notification types. That word is the client's and does not change; in code and in the staff
app, "project" means only the folder.

### 5.2 Pipelines and steps (phase 1)

```ts
type PipelineStep = {
  key: string;                         // stable; a fixed step's key is its catalog key
  label?: string;                      // custom only; absent = translated by key (fixed and seeded steps)
  fixed?: FixedStepKey;                // "quoted" | "ordered" | "in_production" | "delivered" | "invoiced" | "reclamation"
  turn?: "staff" | "client";           // custom only
  outcome?: "open" | "won" | "lost";   // custom only; default open
  editable?: boolean;                  // custom only; default true — "configurations can be edited here"
  stallDays?: number;                  // flag a configuration sitting here longer
  criteria?: string[];                 // "passed when", shown on the board and the configuration's page
};
```

**The fixed-step catalog** (`FIXED_STEPS`, code, replaces `SAP_STEPS`), in its one order:

| Key | Entered when (the base link) | Needs | Outcome |
|---|---|---|---|
| `quoted` | its quotation is posted (createQuote); the lines carry `U_CF_Config` | SAP | open — the client's turn on a client's request |
| `ordered` | an order line's base is one of its quotation lines (BaseType 23) | SAP | won |
| `in_production` | a Beas work order position's base (`WorkorderPos.BaseType` `'K'`, `BaseDocEntry` = the order's **DocNum**, `BaseLineNumber2` = its LineNum) is one of its order lines | Beas | won |
| `delivered` | a delivery line's base is one of its order lines (17) | SAP | won |
| `invoiced` | an invoice line's base is one of its order (17) or delivery (15) lines | SAP | won |
| `reclamation` | an **open** Beas reclamation's base (`baseObjType` `'O'`, `baseDocEntry` = the order's DocEntry, `baseLineNum` = its LineNum) is one of its **order** lines | Beas | won, drawn Critical |

A work order names its sales order by `BaseType 'K'` and the order's **DocEntry**, and the line by its
LineNum in `BaseLineNumber2` (the founder's mapping, review 2026-11-24 — a first reading of hera's samples
as DocNum + `BaseLineNumber` only coincided there). Read live on hera (2026-11-23): a reclamation names the **sales order** (`baseObjType 'O'`, by
DocEntry and LineNum) — not a delivery or an invoice; open = `finishDate` empty (status 1 rows can be
finished). So `reclamation` needs `ordered` in its pipeline.

**Reclamation is an overlay, not a further step.** The other fixed steps move forward only, to the
furthest document (today's rule). Reclamation sits above them: while an open reclamation hangs off one
of the configuration's order lines, its step is `reclamation`; when none is open any more,
it drops back to its furthest other fixed step (a `moved` event, by `sap`). An invoice raised during a
reclamation leaves it on `reclamation` and is what it drops back to. So the Reclamation column holds
open reclamations only. The canvas draws it as a branch under Delivered and Invoiced.

**Beas steps need Beas.** `sap_connection.beas` (boolean) is written by `agentStatus` from `/health`'s
`services.beas`, on every status read. The seeded pipelines carry both Beas steps; in a workspace
without Beas they are inert: drawn dimmed on the canvas ("needs Beas"), and dropped by
`activeSteps(pipeline, { beas })` (pure) everywhere else — `enterFixed`, the board's columns, the lists,
the progress on a configuration's page and the portal journey. A workspace that installs Beas later gets
them with no edit. The trace walks Beas only when the flag is set and the pipeline holds a Beas step.

**Labels.** Fixed steps and the seeded custom steps carry no `label`: they are translated by key in both
apps and in server mail, as today's statuses are (the seeded keys are today's status names: `draft`,
`submitted`, `in_review`, `accepted`, `declined`, `lost`), so a Spanish or Basque client keeps reading
their language. A step an admin names carries its text, one language for everyone. `ponytail:` one text
per custom step; per-language labels when a tenant asks.

**A valid pipeline** (`pipelineProblems(steps, kind, { sap })`, pure, one refusal naming every problem,
the gate on save — `checkModel`'s pattern): keys unique; the first step is custom; fixed steps appear at
most once each and in catalog order (custom steps may sit before, between and after them); a
configuration pipeline in a workspace with SAP holds `quoted` (quoting is what locks a configuration,
rule 4); `reclamation` only with `ordered` (its base); at least one open custom step; labels 1–60
chars; `stallDays` a positive integer; a pipeline that is the portal default starts with a client step
(else clients create requests they can never edit); a deal pipeline (phase 2), and every pipeline of a
workspace without SAP, has custom steps only.

**Editing a pipeline configurations sit on** (`pipelines.ts`, server-side, with the counts per step): a
step configurations sit on may not be removed, change its turn, or move across a fixed step; the first
step may not change while configurations sit on it; a custom step's key never changes (keys are
generated on add). Everything else (labels, outcome, `editable`, stall days, criteria, new steps
elsewhere) applies to them at once.

**Defaults** — seeded for every workspace (`afterCreateOrganization`, beside `seedViews`; the migration
seeds existing ones). Each origin has one default pipeline per workspace (`default_for`). Phase 1 seeds Requests and
Quotes; the deal pipeline is seeded with phase 2. The seeded Requests' **Submitted** is not editable:
staff accept a request (Submitted → In review, which assigns them) before editing or quoting it, as
today (`REQUEST_ACCEPT_FIRST`).

```
Requests (default for portal requests)     Quotes (default for staff configurations)
 Draft            client                    Draft            staff
 Submitted        staff · not editable      Quoted           ■ fixed
 In review        staff                     Ordered          ■ fixed
 Quoted           ■ fixed                   In production    ■ fixed (Beas)
 Accepted         staff                     Delivered        ■ fixed
 Ordered          ■ fixed                   Invoiced         ■ fixed
 In production    ■ fixed (Beas)            Reclamation      ■ fixed (Beas)
 Delivered        ■ fixed                   Lost             lost
 Invoiced         ■ fixed
 Reclamation      ■ fixed (Beas)           New customers (default for deals, phase 2)
 Declined         lost                      Demo booked      staff
                                            Demo held        staff · stalled after 50 days
                                            Offer sent       staff · stalled after 50 days
                                            Won              won
                                            Lost             lost
```

### 5.3 The trace — base references

A record finds what came of it by walking forward hop by hop; each hop reads the next documents filtered
on their base fields and credits them **per line**. No id travels the whole way.

```
deal (phase 2)          ← configuration.base_type = 'deal', base_entry
configuration           ← Quotations/DocumentLines.U_CF_Config
quotation line          ← Orders/DocumentLines         BaseType 23, BaseEntry, BaseLine
order line              ← WorkorderPos (Beas)          BaseType 'K', BaseDocEntry, BaseLineNumber2
order line              ← DeliveryNotes/DocumentLines  BaseType 17, BaseEntry, BaseLine
order or delivery line  ← Invoices/DocumentLines       BaseType 17 or 15, BaseEntry, BaseLine
order line              ← Reclamation (Beas)           baseObjType 'O', baseDocEntry, baseLineNum
```

`lineChain` gains the two Beas hops, on the Beas transport, when §5.2 allows them: after the Orders hop,
one read of `WorkorderPos` filtered on `BaseType` and an OR group of the credited orders' DocNums,
then their `Workorder` headers (DocNum, DocDate, CardCode, status); after the Invoices hop, one read of
`Reclamation` filtered on `baseObjType` and an OR group of the credited orders' DocEntries. Credit by line, exactly as the SAP hops do, so a reclamation on A's order line never moves
B quoted beside it. No `$crossjoin` is needed: both Beas entities carry their base on the row.
`ChainEntity` grows `Workorder` and `Reclamation`; `furthestOf` ranks the other fixed steps and reports
an open reclamation apart. Everything that reads the chain gets them: `advanceSapSteps`, the timeline's
chain (a Beas document drawn like a SAP one, without a link — Confire has no Beas page), the portal's
fence (both Beas entities carry a CardCode). `quotationsBehind` (the walk back, for document mail)
needs no Beas hop. `ponytail:` the SAP hops' caps hold (25 quotations a walk, OR groups in the URL).

### 5.4 The rules — the whole state machine

`allowedMove(pipeline, configuration, actor, to)` (pure, tested) and the writers in §5.6:

1. **Fixed steps move only with their documents, and the documents win.** A configuration enters a fixed
   step only through `enterFixed`: from **any custom step** (an order on a quotation staff reopened, or
   on a configuration marked Lost, still makes it Ordered — the document exists), and from a fixed step
   only forward, `reclamation` aside (§5.2); a jump (quoted straight to invoiced) is one move. A fixed
   step the pipeline lacks, or the workspace cannot reach, is skipped (the timeline still shows the
   document). Past `quoted` nobody moves a configuration by hand. (Today a reopened configuration ignores
   an order on its quotation, `STEP_FROM`; that exception goes.)
2. **Staff** may move a configuration to any custom step of its pipeline, forward or back. Leaving
   `quoted` for a custom step before it is today's *reopen* (the next quote modifies the open quotation);
   leaving it for a custom step after it (Accepted, Negotiation) is allowed. The first staff move on a
   configuration with no assignee assigns the mover (today's *accept*).
3. **A client** may move a configuration only while it is the client's turn (a client custom step, or
   `quoted`): **forward** to the next step if it is custom (submit; accept the quote), or **back** from
   `quoted` to the nearest custom step before it (decline the quote). And a client may **undo its own
   last move out of a client custom step** while nothing has happened since (today's *withdraw*);
   accepting a quote is final, as today (`QUOTE_ALREADY_ANSWERED`).
4. **Editing a configuration**: allowed while its step is custom, `editable`, sits **before the
   pipeline's first fixed step** (any custom step, in a pipeline without fixed steps), and its turn is the
   actor's. **Quoting** posts only from a step where staff may edit, so not from Submitted (accept first)
   nor from a step after `quoted` (Accepted, Declined, Lost). On a
   configuration without a portal company every custom step counts as staff's. After `quoted`
   (Accepted, Negotiation, Lost) the quotation stands: changing it means moving back before `quoted`
   (reopen), and the next quote modifies the open quotation and enters `quoted` again. This one rule
   replaces `canWrite`, `writableBy` and `staffWritable`.
5. **Staff never see a client's private draft**: a portal configuration the client put on its
   pipeline's first client step **itself** — by creating it, or by undoing its submit — is hidden from
   staff (today's `internalVisible`). A request staff sent back there stays visible ("Changes
   requested"), as `returned` is today. `move()` keeps that as a `client_private` boolean so lists filter
   it in SQL.

Today's ten transitions map onto these without a special case: submit/resubmit = client forward from
Draft; withdraw = undo; accept = staff Submitted → In review; send back = staff back to Draft with a note
(`returned` stops being a status — the portal shows "Changes requested" when a client step was entered
by a staff move); decline = staff to Declined; quote = `enterFixed("quoted")`; reopen = staff out of
`quoted`; quote accept/decline = client forward/back from `quoted`; `advanceStep` = `enterFixed`.
`quote_response`/`quote_responded_at` disappear: an answer is a move.

**Revisions** (spec 2026-10-07 §7.4) keep their meaning: a move from a client step to a staff step, and
entering `quoted`, freeze the configuration's inputs on the move's event; a move out of a staff step
toward the client (a client step or `quoted`) writes one `revised` event per round, diffed against the
last freeze. The submit gate stays: a client's forward move carries the `calculatedAt` it checked
(`expectCalculatedAt`).

**Status words and colours** (`projectStatus.ts`, both apps): the label is the step's (translated by key,
or the admin's text — §5.2). State: first step → None; lost → Negative; `reclamation` → Critical; won
or fixed → Positive; client's turn → Critical; staff's turn → Information. The portal home's journey
(`journey.ts`) derives from the pipeline's active steps the same way: position = index among non-lost
steps (`reclamation` sits at the step it would drop back to, its state Critical); next = whose turn;
rank = client's turn first, then staff's, then the private draft, then finished (won terminal or lost).

### 5.5 Data model (phase 1)

```
pipeline             id, tenant_id, kind ("config" | "deal"), name, steps jsonb (PipelineStep[]),
                     default_for text null ("portal" | "internal" for config, "deal" for deal;
                     unique per tenant where not null), updated_at
project              id, tenant_id, name, card_code null, created_by, created_at, updated_at   ← the folder
configuration        renamed from config_project
                     + pipeline_id, step, step_at, client_private,
                       project_id null (→ project, on delete set null)
                     − status, quote_response, quote_responded_at
                     (phase 2: + base_type, base_entry — the deal it was made for)
configuration_event  renamed from config_project_event; project_id → configuration_id
configuration_file   renamed from project_file; project_id → configuration_id (null = the branding logo, as today)
assistant_thread     project_id → configuration_id
ai_usage             project_id → configuration_id
sap_connection       + beas boolean not null default false
```

- **Renames.** The event table's is the founder's ask; the rest are my call, so that "project" means only
  the folder. TypeScript follows: `configuration`, `configurationEvent`, `configurationFile`,
  `configurationId`; `project-lifecycle.ts` → `lifecycle.ts` (it writes deal steps too in phase 2);
  `project-timeline.ts` → `config-timeline.ts`. Index names follow their tables. Unchanged: the portal's
  word and URLs, the notification type ids (opt-out rows store them), `U_CF_Config`, every row's id.
- **Event kinds** become `created`, `moved`, `revised`, `comment`, `file`, `assigned`,
  `document_sent`. `moved` carries `{ to, by: "staff" | "client" | "sap" }` plus what the step needs (a
  quotation's `docEntry`/`value`/`inputs`, a fixed step's `SapStepPayload` — its `entity` now also
  `Workorder` or `Reclamation` — frozen inputs).
- **The customer stays on the configuration** (`customer`, `{cardCode, cardName}`), as today. A
  project's `card_code`, when set, is every one of its configurations' customer (§5.6).
- **Quotations stay per configuration**: each keeps `b1_doc_entry`, `b1_company`, `quoted_at`,
  `quoted_value`/`quoted_cost`, `sap_step_at`; several of one customer still share a quotation through
  *Copy to → Quotation* (spec 2026-11-16).
- Deleted: `PROJECT_STATUSES`, `SAP_STEPS` (→ `FIXED_STEPS`), `QuoteResponse`, `TRANSITIONS`,
  `internalVisible`, `writableBy`, `canWrite`, `quotedOrLater`, `staffWritable` and the `claim` status.

**The migration** (one, `drizzle-kit migrate`-safe, no prompts). Nothing moves between rows: every
configuration keeps its id, its events, its files and its links.
1. Rename the tables, columns and indexes above; add `sap_connection.beas`.
2. Create `pipeline` and `project`; seed Requests and Quotes per workspace.
3. Steps: a portal configuration goes to Requests, an internal one to Quotes. `step_at` = the latest
   status event's `at`, else `updated_at`; `client_private` = portal and `draft`.

| Old status | Requests | Quotes |
|---|---|---|
| draft | Draft (client_private) | Draft |
| submitted / in_review | Submitted / In review | — |
| returned | Draft (last move by staff → "Changes requested") | — |
| declined | Declined | — |
| quoted | Quoted, or Accepted when `quote_response = accepted` | Quoted |
| ordered / delivered / invoiced | same | same |

4. Events: every status kind becomes `moved` with `to` mapped by the same table and `by` from the
   kind (submitted/withdrawn/resubmitted/quote_* → client; ordered/delivered/invoiced → sap; the rest
   staff); payloads kept.
5. Notification opt-outs of replaced types move to their replacement (§5.6).
6. Stored references to `status` become `step`, values mapped by the same table (the seeded keys are
   the old status names, so most map to themselves): the filters in `ui_view` rows (shared and
   personal) and the Configurations datasets of saved reports. Without this, `list-sql.ts` and
   `reports/validate.ts` refuse them for naming a field that is gone.
7. Drop `status`, `quote_response`, `quote_responded_at`, `config_project_tenant_status_idx`.

### 5.6 Writers and readers (phase 1)

`lifecycle.ts` stays the **only writer** of `configuration.step`, `configuration_event` and a
configuration's files, both processes importing it:
- `move(tenantId, configId, to, actor, { note, expectCalculatedAt })` — locks the row, checks
  `allowedMove`, writes step + `step_at` + `client_private` + assignee-on-first-staff-move, the `moved`
  event and any revision, in one transaction; notifies after commit.
- `enterFixed(tenantId, configId, key, doc, userId | null)` — createQuote's post and `advanceSapSteps`;
  forward only, `reclamation` in and out per §5.2; skips a key the pipeline lacks or `activeSteps` drops.
- `assertWritable(tenantId, configId, actor)` returns the step it checked; the input `UPDATE` that
  follows repeats `step = <that step>` in its `WHERE` (replaces `writableBy`'s race guard).
- `addComment`, `addFile`, `addDocumentSent`, `assign`, `configurationFileFor`, `recordCreated`:
  unchanged but for the names.
- `createConfiguration` (portal new request, staff *New configuration*, assistant, MCP): a configuration
  at its pipeline's first step. Staff may pick the pipeline (the origin's default preselected) and a
  project to file it in; the portal, the assistant and MCP use the origin's default and no project.
- `pipelines.ts`: the only writer of `pipeline` (save with `pipelineProblems`, the in-use check,
  defaults), admins only.
- `projects.ts`: the only writer of `project` and of `configuration.project_id`, staff
  (`userProcedure`): create (a name, an optional customer, optionally the configurations to file),
  rename, delete (the folder only — its configurations stay, unfiled), add and remove configurations. A
  project with a customer refuses a configuration of another; setting a customer on a project refuses
  while it holds another's. No event is written: a folder has no history.

**Quoting** is unchanged: `createQuote` per configuration, or several of one customer as one quotation
through *Copy to → Quotation*; each configuration keeps its own `b1_doc_entry` and its own step,
following its own lines. A project's page offers *Copy to → Quotation* over the configurations selected
in it.

**Fixed steps**: `advanceSapSteps` walks `lineChain` (with the Beas hops when §5.2 allows) and calls
`enterFixed` with each configuration's furthest fixed step and whether a reclamation is open. A
configuration whose chain lost its open reclamation drops back on the same read. **Which ones are
walked** (today: quoted, ordered, delivered; an invoiced one never again): every configuration with a
quotation whose last fixed-step date (`sap_step_at`, else `quoted_at`) is within 12 months, whatever its
step — rule 1 needs reopened and Lost ones, the overlay needs invoiced ones — and every one on
`reclamation` until it drops back. `ponytail:` a 12-month window; a workspace setting if a tenant's
warranty runs longer.

**Notifications** (`notify.ts`, `NOTIFICATION_TYPES`): `request.submitted`, `request.resubmitted`,
`request.quote_accepted`, `request.quote_declined` → **`request.moved`** (staff: a client moved a request
to staff's turn); `project.accepted`, `project.returned`, `project.declined` → **`project.moved`**
(client: any move of their request they did not make, except into the private draft — so accepting a
request still tells them, as `project.accepted` did). An opt-out carries over to the replacement when the
user had switched off every type it replaces. New: **`project.production`** (client, like
`project.order`/`delivery`/`invoice`) and **`reclamation.opened`** (staff: the assignee, else every staff
member — internal configurations included, unlike other internal events; never the client, who raised
it). `project.quoted`, `project.order`/`delivery`/`invoice`, comments, files, `request.assigned`,
`client.onboarded` and `document.mail_failed` stay. Who is eligible is otherwise unchanged.

**Elsewhere**: `home.progress`, the portal home and lists, `requests.ts`/`configs.ts`/portal
`projects.ts`, the assistant's `assistant.start` and tools, MCP, and the Configurations report dataset
(`reports/confire.ts`, now with pipeline, step and project) read steps instead of statuses.

### 5.7 Screens (phase 1)

**Configurations and Requests** stay the two lists they are (`list-sql.ts`), reading steps: Name,
Customer, Project, Pipeline, Step, Assignee, Value, In step (days, stalled flagged), Updated. Their
seeded shared views (`SEEDED_VIEWS` `configs`/`requests`) keep All · Open · Mine and gain Stalled.
Step keys differ per pipeline, so views filter on pseudo-fields `list-sql.ts` resolves from each row's
pipeline, as it does `mine`: `outcome` (Open = the step's outcome is open: open custom steps and
`quoted`), `turn` (staff | client) and `stalled` (`step_at` + the step's `stallDays` < now). On the Configurations list, selected rows
get **Add to project** (an existing one, or a new one named on the spot). Each list has a **List | Board**
toggle; the board draws one pipeline (a picker, the list's default preselected) as columns:

```
Requests ▾                                                         [ List | Board ]
 Submitted (2)        In review (3)          Quoted ■ (4)           Accepted (1)
 ┌──────────────────┐ ┌──────────────────┐   ┌──────────────────┐   ┌──────────────────┐
 │ Conveyor line    │ │ Belt 600 mm      │   │ Curve 90°        │   │ Hopper 2t        │
 │ Bombas Arrieta   │ │ Talleres Ugarte  │   │ Norvia           │   │ Fundiciones Lea  │
 │ €48,200 · 3 d    │ │ — · 61 d ⚠       │   │ €12,900 · 8 d    │   │ €7,400 · 2 d     │
 │        Move to ▾ │ │        Move to ▾ │   │                  │   │                  │
 └──────────────────┘ └──────────────────┘   └──────────────────┘   └──────────────────┘
```

Cards move through a **Move to** menu listing only allowed targets (a note asked where today's
transitions ask one, `promptNote`); fixed columns accept nothing. The board reads SAP for the cards it
shows (`configs.progress`, as the list does), so fixed columns are current when it opens.

**A configuration's page**: today's pages — the form for an internal configuration, `ProjectOverview` for
a client's request — with the step and its criteria in the header, the allowed moves as actions, the
pipeline's active steps as the progress, and its project, when filed, as a link. URLs unchanged
(`/configs/$id…` staff, `/projects/$id…` portal).

**Projects** (staff app, new): a local ListReport over `project` (Name, Customer, Configurations,
Updated; views All · Mine) and an `ObjectPage` per project at `/projects/$id`: the name and customer in
the header, one section with its configurations (Name, Step, Value, Updated) and the actions *New
configuration*, *Add existing*, *Remove* and *Copy to → Quotation*.

**Settings → Pipelines** (admins; Settings' tabs pattern): a tab listing the pipelines (Name, Default
for, Steps, Configurations on it; *New pipeline*; *Delete* refused while a configuration uses it). Each
pipeline opens on its own page, an `ObjectPage` with an explicit Save (`useObjectRecord`) whose one
section is the canvas, a section template over the record's `steps`:

```
Pipeline: Requests    Default for: [Portal requests ▾]                       [Save] [Cancel]
┌────────────────────────────────────────────────────────────┬─────────────────────────────┐
│ · · · · · · · · · · · · · · · · · · · · · · · · · · · · · ·│ Submitted                 ✕ │
│ ╭────────╮   ╭─────────╮   ╭─────────╮   ╭────────╮        │ Name     [Submitted      ]  │
│ │👤 Draft│─+─│⚙ Submit.│─+─│⚙ In rev.│─+─│🔒Quoted│─+─ …   │ Turn     (Staff)( Client )  │
│ │ client │   │staff ⏱5d│   │ staff   │   │ SAP    │        │ Outcome  [Open ▾]           │
│ ╰───┬────╯   ╰─────────╯   ╰─────────╯   ╰────────╯        │ Stalled  [ 5 ] days         │
│     ┊ from any step                                        │ Passed when                 │
│ ╭───┴──────╮   … 🔒Delivered ─+─ 🔒Invoiced                 │  [Request complete ×]       │
│ │✕ Declined│          └────┬────┘                          │                             │
│ ╰──────────╯        ╭──────┴───────╮                       │ [◀ Move] [Move ▶] [Delete]  │
│                     │⚠ Reclamation │ needs Beas            │                             │
│ · · · · · · · · · · ╰──────────────╯ · · · · · · · · · · · ·│                             │
└────────────────────────────────────────────────────────────┴─────────────────────────────┘
```

Built from UI5 pieces and CSS — no new dependency:
- **Canvas**: a scrollable `div` (panning is native scroll) on n8n's dotted ground (a `radial-gradient`
  of a Horizon colour). The layout is computed from the step list; no position is stored. The main chain
  runs left to right; lost steps sit under its start, joined by a dashed line marked "from any step";
  `reclamation` hangs under Delivered and Invoiced, joined to both.
- **Node**: a `Card` with a `CardHeader` — the label as title, turn and outcome as subtitle, an `Icon` in
  the `avatar` slot (client's turn, staff's turn, fixed with a lock, won, lost, reclamation), a `Tag`
  for "stalled after" and for "needs Beas", a "…" `Button` in the `action` slot opening a `Menu` (Move
  left, Move right, Delete; a fixed node: Delete only). A selected node and a node with a problem are
  outlined in Horizon's selection and error colours.
- **Lines**: one `<svg>` under the nodes, paths computed from the nodes' boxes (`ResizeObserver`), drawn
  in Horizon's border colour with an arrowhead `marker`, dashed for the exits.
- **"+" on each line**: a small round `Button` (icon `add`) opening a `Menu` — n8n's node picker: Custom
  step, Won, Lost (custom steps with that outcome preset), and the fixed steps catalog order allows at
  that point (the Beas ones only with Beas).
- **Node settings**: a side column (`FlexibleColumnLayout`, two columns) with a `Form`: `Input` (name),
  `SegmentedButton` (Staff | Client), `Select` (Open | Won | Lost), `Switch` (configurations can be
  edited here), `StepInput` (stalled after, days; empty = never), `MultiInput` with tokens (passed
  when). A seeded step's name field shows its translated name until the admin types one. A fixed node shows, read-only, the document
  that enters it and its base link.
- **Reordering**: native HTML5 drag on custom nodes (UI5's `movable` works only inside Table, List and
  Tree), checked by a pure `canDrop(steps, from, to)` that refuses what `pipelineProblems` would (a fixed
  step out of catalog order, a fixed step first) — `ParamsTab`'s `canDrop`/`applyMove` pattern. Fixed
  nodes do not drag. Keyboard: the nodes are a `role="list"` in pipeline order; arrow keys move focus,
  Alt+←/→ moves the node, Enter opens its settings, Delete removes it.
- **Problems**: `pipelineProblems` is the record's `validate` (fields as `<stepKey>:<field>`, `other` for
  the rest), shown by `PageMessages`; the node with a Negative message gets the error outline and the
  settings field its value state.

### 5.8 Tests (phase 1)

Pure and tested: `pipelineProblems`, `allowedMove` (each of today's ten transitions as a case, plus
custom pipelines and a non-editable step), the in-use save checks, the walk's eligibility,
`activeSteps` (with and without Beas), the reclamation overlay (open → `reclamation`;
finished → back to the furthest fixed step; an invoice during it keeps it there), `furthestOf` with Beas
documents, the canvas's `canDrop`, the status state rule, `journey.ts` from a pipeline, the revision
freeze/diff points. Integration: `lineChain`'s Beas hops against the test agent (A's reclamation does not
move B on the same quotation; Beas off = no Beas read); `projects.ts` (the customer rule; deleting a
project leaves its configurations); a migration test over a fixture with every old status, event kind, a
file, a quotation shared by two configurations (each keeps its own step), and a `ui_view` and a saved
report filtering on `status`; the existing lifecycle,
portal-journey and document-mail suites rewritten to `move`/`enterFixed`.

### 5.9 Phase 2 — the CRM core

**A workspace without SAP.** A per-workspace `sapOptional` flag, set only by an operator on the admin
panel's workspace page. With it, `sap.lobby` does not send admins to pairing, the B1 pages and the
model builder leave the side navigation, and quoting is unavailable (fixed steps never happen; such a
workspace's pipelines use custom steps only). Confire's own workspace is the first.

**Data** (all per tenant; the CRM tables are staff-only — no portal reader):

```
company       id, tenant_id, name, card_code null (unique per tenant where not null),
              domain (unique per tenant where not null: the dedupe key), website, phone (switchboard),
              country (ISO), region, cnae, employees (band), facts jsonb, fit jsonb, signals jsonb,
              state ("active" | "proposed" | "rejected"), reject_reason, owner_id, run_id,
              recontact_at, exclusion_checked_at (switchboard), created_at, updated_at
person        id, tenant_id, company_id, name, title, email, phone, linkedin_url, how_we_know,
              source jsonb {kind: manual|run|vendor|portal|demo_form, ref, at},
              channels jsonb {email?, phone?, whatsapp?: Permission}, notice_sent_at, objected_at,
              exclusion_checked_at (direct phone), created_at
deal          id, tenant_id, pipeline_id, step, step_at, name, company_id, person_id null,
              assignee_id, value numeric null, created_by, created_at, updated_at
activity      id, tenant_id, company_id, person_id, deal_id, kind (call|meeting|email|note|task|move),
              outcome (no_answer|call_back|not_interested|meeting_booked|wrong_person|connected),
              note, payload jsonb (a move's {from, to}), due_at, done_at, user_id, created_at
configuration + base_type, base_entry   (base_type 'deal': the deal it was made for)
crm_settings  tenant_id, doc jsonb (ICP rules, rubric, provider keys encrypted, monthly budget)
```

`Permission = { state: "allowed" | "objected", basis: "consent" | "customer" | "legitimate_interest",
evidence, at, by }`. A **fact** is `{ value | "unknown", source: { url, quote, fetchedAt, model } |
{ by: userId } }` — the configurator's per-field provenance (`ValueSource`) extended to the web.
A task is an activity with `due_at` and no `done_at`; a company's next step is its earliest open task.

**Deals.** A deal moves on a deal pipeline (custom steps only), by staff, under `allowedMove`'s rule 2,
written by `lifecycle.ts`' `moveDeal`; each move is an activity of kind `move`, so a deal's timeline is
its activities. *New configuration* on a deal's page makes a configuration whose base is the deal (its
customer the deal company's CardCode, once the company is a SAP business partner). The deal page walks
the trace forward: its configurations, their steps, and their SAP and Beas documents (`lineChain`). A
deal's step never follows its configurations on its own: staff move it to Won.

**Channel rules** (`channelRule(country, channel, person)`, pure, a table in code, tested): Spain and
Germany email → needs a recorded permission (consent or customer); France email → allowed when
job-relevant, with the source line and an opt-out in the draft; any other country → needs permission
(strict by default); phone → allowed once the exclusion-list check of **the number being called** is
recorded (a person ticks it, with the date — no integration; the switchboard's on the company, a direct
number's on the person); LinkedIn → always a human task; WhatsApp → needs consent. An objection anywhere
sets `objected_at`: every channel closes at once and for good. The UI disables what a rule refuses and
says why.

**Calling desk** (`/crm/desk`): today's calls — open call tasks due by today, then accepted companies
never contacted, ranked by fit and intent (§5.10; by date added until phase 3). One row opens the brief:
facts with their ✦ source marks, people, last activities, the switchboard as a `tel:` link. Logging is
one click plus an optional note, and the outcome sets the next step:

| Outcome | Next step |
|---|---|
| No answer | call again in 2 working days |
| Call back | a call task on the date given |
| Not interested | company parked, `recontact_at` in 6 months (editable) |
| Wrong person | a note of who to ask for; call again tomorrow |
| Meeting booked | a deal on the deal pipeline's first step, the person attached, the date as a task |

On a first contact the desk asks for the art. 14 notice (a per-language template naming the source) and
records `notice_sent_at`. "They asked for information by email" on a logged call records an email
permission (basis consent, the call as evidence). **Follow-up email** opens the user's mail client
(`mailto:` with subject and body) and logs an `email` activity — Confire sends nothing.

**Companies, people and deals** pages: a ListReport each (companies' views: All, Mine, To review,
Parked, Due today; deals': All, Mine, Stalled, and a board per deal pipeline) and an `ObjectPage` per
company (facts, people, activities timeline, deals, permissions) and per deal (step and criteria,
activities, its configurations and their documents).

**Inbound demo requests**: `demo-request.ts` keeps awaiting its mail and also writes, in the sales
workspace named by `SALES_WORKSPACE` (a slug, server env), the company, the person (an email
permission, basis consent, the form as evidence) and a call task due now. This retires the file's
`ponytail: no table` comment. `// ponytail:` one fixed sales workspace by env; a setting if another
tenant ever needs its own site form.

**Stalled**: computed on read (`step_at` + the step's `stallDays` < now) for deals as for configurations.

### 5.10 Phase 3 — AI prospecting and enrichment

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

**Review queue** = the *To review* view: accept (→ active, appears on the desk) or reject with a reason
(not a manufacturer, too small, too big, not on B1, competitor, other). The last rejections with their
reasons ride the next runs' research prompt as examples, which is how the rubric learns.

**Who to call**: the research returns roles and names the company publishes (team pages); a named
person's direct number is fetched **only on request** (*Find direct phone*) from the tenant's own
enrichment provider key, cost logged on the person's `source`. The CRM ships with one provider adapter: phase 3 starts with a paid test of two
providers on about 100 real Spanish manufacturing contacts (FullEnrich — waterfall, mobiles, pay on
success — as the default candidate), and the adapter is written for the winner (§9).

**AI after a call or demo**: *Fill from notes* on an activity proposes updates — next step and date,
the person's role, the deal's problem / who decides / timeline, an email permission if the note says so
— shown before → after, applied on Accept (the B1WriteCard pattern, outside the chat). *Draft follow-up*
writes the email in the person's language from the note, into the `mailto:` link.

### 5.11 Security and privacy

- Tenant boundary unchanged: every new table carries `tenant_id`; procedures are `userProcedure`,
  pipelines and `crm_settings` `adminProcedure`; the portal reads configurations, steps, events and files
  under its fence and nothing of projects or the CRM tables.
- Beas documents reach the portal only through the chain, fenced by their CardCode like SAP's.
- Confire is the processor for tenants; no table, cache or prompt mixes two tenants' companies.
- Provider keys are `encryptSecret`ed and never answered; tests drop `THEIRSTACK_API_KEY` and every
  provider key in `scripts/test-preload.ts`, as they drop the others.
- Nothing sends: no mailer, no dialer, no LinkedIn or WhatsApp call exists in the CRM.
- The research agent has only web search and fetch, reads only public pages, and its output is checked
  against what it fetched.

## 6. Order of work

Phase 1 is one big-bang change behind a single migration, shipped alone: the renames first (mechanical,
type-checked), then pipelines and steps, the Beas hops, folders, the board and the canvas. Phase 2 then
makes Confire's workspace usable for selling (desk, companies, deals, demo requests); phase 3 adds the AI.
Phase 3's spend starts only when the founder runs a list.

## 7. Left to the builder

- The live reads on hera that §5.2 marks `unverified` (the `live-b1-probe` recipe), before the Beas hops
  rely on them.
- The canvas's geometry, icons, CSS and spacing; the board's layout component; the `Move to` menu's
  wording; the reasons list's exact codes.
- How `list-sql.ts` filters a step by label across pipelines (the step key is per pipeline).
- Whether `web_search_20260209`/`web_fetch_20260209` pass through `@tanstack/ai-anthropic` (the
  installed 1.0.0 names `web_search_20250305`/`web_fetch_20250910`); if not, the research call uses the
  older variants or the provider-tool escape hatch the adapter has — never a second provider seam.
- Where `sapOptional` lives (`organization.metadata` through Better Auth, or a Confire-owned settings
  row) — whichever needs no generated-schema change.
- The order of the migration's statements and its fixture.

## 8. Calls made in this design (the founder's to check)

- Renaming `config_project` → `configuration`, `project_file` → `configuration_file`, the `project_id`
  columns → `configuration_id`, `project-lifecycle.ts` → `lifecycle.ts`, beside the event table you asked
  for; the portal keeps its word "project".
- Reclamation is an overlay: on while a Beas reclamation is open, back to the furthest step when it closes.
- `reclamation.opened` tells staff (internal configurations included); `project.production` tells clients.
- Beas steps are in every seeded pipeline and inert without Beas.
- The canvas draws an ordered chain; its lines do not decide which moves are allowed.
- Every configuration pipeline of a SAP workspace holds `quoted`; the portal default starts with a client step.
- Steps carry an `editable` switch; the seeded Submitted is off, so staff still accept before editing or quoting.
- Seeded steps stay translated by key; a step an admin names is one text for every language.
- On a pipeline in use: no removing, re-turning or moving a step across a fixed step while configurations
  sit on it, and no changing the first step; the rest applies to them at once.
- SAP and Beas are walked for 12 months after a configuration's last fixed step, and while a reclamation is open.
- Views' Open means "the step's outcome is open"; stored views and reports on `status` are rewritten to `step`.
- The deal pipeline is seeded with phase 2, not phase 1.
- A project with a customer refuses configurations of another; deleting a project leaves its configurations.
- Projects are staff-only and write no events.
- A deal's moves are activities; a deal does not follow its configurations' steps by itself.
- Configurations and Requests stay two lists, each with a board; no drag and drop on the board.
- Confire's own selling happens in its own workspace on the app; the admin panel gets no CRM.
- No mirroring to SAP's Sales Opportunities.
- `returned` stops being a status; a request sent back sits in Draft and reads "Changes requested".
- The three seeded pipelines and their steps (§5.2); the deal pipeline's 50-day stall flag.
- Follow-up email via `mailto:`; no sending infrastructure. Runs start by hand; no schedule.
- Research on `ASSISTANT_MODEL` (the project's model seam), metered and capped like the assistant.
- SAP wins: an order moves a configuration to Ordered from any custom step, Lost and reopened included.
- Configurations are editable only before the first fixed step; accepting a quote is final.
- Staff pick a pipeline on *New configuration*.
- Clients hear of every move of their request they did not make (`project.moved`).
- The exclusion-list check is a dated tick per number, not an integration.

## 9. The founder's tasks (not code)

- A Spanish lawyer on three points: whether LSSI art. 21 covers named professional addresses in pure B2B;
  whether a promotional LinkedIn message counts as an electronic communication there; whether the
  400-prefix rule for sales calls applies to calls to businesses.
- The balancing test (legitimate interest) for calling, written once; the art. 14 notice text in es/eu/en.
- Access to the Lista Robinson consultation service as an advertiser (the check phase 2 records by hand).
- A TheirStack account (from $49/month) when phase 3 starts, and the paid two-provider enrichment test.

## 10. Open questions (the founder's)

1. **Phase 2: the CRM for Confire's workspace only, or for every tenant?** _(asked 2026-11-23)_

## Sources

The research report and its notes (`docs/superpowers/research/`), which cite every legal, pricing and
market figure used here. Beas's entities: the cached metadata of hera's company (`sap_cache`
`beas_schemas`, read 2026-11-23).
