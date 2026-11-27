# CRM and sales-pipeline management, state of the art (November 2026): light, AI-native CRMs and long-cycle, high-ticket B2B

Research notes, written 2026-11-23. Scope: what a light in-house CRM (TypeScript, Postgres, Claude) should take from today's tools, and the implementation realities of the hard parts (email/calendar sync, notetakers, consent). Every claim has a source. Sources older than 2025, or vendor/competitor marketing, are flagged inline. The shared web-search budget ran out partway through. After that, only known URLs could be fetched (see the Gaps sections).

## 1. AI-native and light CRMs in 2025–2026: what defines the category; what practitioners call overrated vs. indispensable

### Takeaway
The "AI-native CRM" category (Attio, Day.ai, Lightfield, Clarify, and Twenty on the open-source side) is defined by four things:
- the CRM fills itself from email, calendar and meetings, with no manual entry;
- a flexible schema of objects, attributes and lists that an agent can reason over;
- AI-computed fields and enrichment written back onto records;
- agents that run in the background, priced per use rather than per seat.

The incumbents have responded with agents too. HubSpot's Prospecting Agent costs $1 per recommended lead. Salesforce Agentforce uses Flex Credits at about $0.10 per action. Practitioners consistently rate three things as indispensable: post-call autofill, record and call summaries, and automatic activity capture. They rate as overrated or risky:
- predictive deal scoring;
- generic AI-drafted emails;
- context-free AI coaching;
- unreviewed autonomous writes to records.

### Cited Findings
**Attio**
- Attio's AI Attributes come in four task types:
  - Research Agent (looks up a company or person on the web, e.g. funding history, news);
  - Classify Record;
  - Summarize Record;
  - Prompt Completion (custom question over existing attribute values).
- An AI attribute can be text, select, multi-select, currency or number. Values are recalculated per cell or per column ("Recalculate values with AI"). The post does not say whether values refresh automatically when data changes. Published Feb 2025, page updated Oct 2026. — [Attio blog: Introducing AI attributes](https://attio.com/blog/introducing-ai-attributes)
- Attio's own definition of an AI CRM (July 2026) has six parts:
  - schema flexibility (objects, relationships, fields definable so an agent can reason across them);
  - "connected context" across email, calls, product usage and support;
  - "Auto-enrich every record";
  - call intelligence ("Record and analyze meetings", Pro and above);
  - agents built on Workflows that "research, score, and draft" and write results back to the record;
  - an MCP server.
  — [Attio: best AI CRM (Jul 2026)](https://attio.com/f/best-ai-crm) (vendor page)
- Attio pricing, EUR, per its pricing page:

  | Plan | Price | Per-user Ask Attio credits / mo | Workspace credit pool / mo |
  |---|---|---|---|
  | Free | €0, up to 3 users | 100 | 250 |
  | Plus | €35/mo annual (€45 monthly), 1 user incl., extra users €31 annual | 500 | 1,500 |
  | Pro | €85/mo annual (€110 monthly), extra users €74 annual | 1,000 | 10,000 |
  | Ultra | €850/mo annual, 5 users | 2,500 | 20,000 |

  - The workspace pool pays for workflows and AI features. Extra packs: 5,000 credits for €70/mo (annual).
  - "Communication intelligence: interactions and strength" is on Free. Plus adds email and calendar data; Pro adds next meeting.
  - "Records from email and calendar" are included on all plans.
  - Connected accounts per user: Free 1, Plus 1, Pro 2, Ultra 3+.
  - Email sharing on Free is subject lines and metadata only. Call intelligence is Pro and above.
  — [Attio pricing](https://attio.com/pricing). The same vendor's July 2026 article quotes USD $40 and $100 per month for Plus and Pro ([Attio best-AI-CRM page](https://attio.com/f/best-ai-crm)). These are the regional or earlier prices; they conflict with the EUR page.

**Lightfield**
- Lightfield (formerly Tome) ingests unstructured data from email, calendar, Slack, meetings and support tickets into "flexible schemas":
  - it creates accounts and contacts automatically and backfills up to two years of history;
  - when a schema changes, it re-analyzes history and backfills the new fields;
  - humans approve AI-suggested record updates.
- Pricing is usage-based: $40 per "Seller" (a user with full email and calendar sync) per month plus AI usage charges. The report is internally inconsistent: it also cites $20–30 per seat.
- Funding is $81M total. In November 2025 it was in private beta with "hundreds of teams". — [Contrary Research: Lightfield](https://research.contrary.com/company/lightfield) (report content as of Nov 2025)

**Day AI**
- Day AI passively ingests calls, emails, Slack, billing and product usage, and builds relationship records from Gmail and calendar. The user describes the sales process in plain language and the pipeline stays updated.
- Priced per agent: Free $0, Turbo $24, Professional $60 (pipeline management starts here), Executive $200 per month. — [Lightfield blog: Day AI review, Feb 19 2026](https://lightfield.com/blog/day-ai-review) (**competitor's comparison; its own Lightfield pricing table is inconsistent**)

**Clarify**
- Clarify, the "autonomous CRM", sells the CRM itself for free. It charges usage-based fees only "when our agent does work for you", with no seat price, and agent features can be turned off to cut cost.
- Its agents read emails and call transcripts, spot selling intent and update structured deal fields "with a logged history".
- It is built as an application layer on a data warehouse that handles relational, time-series and unstructured data.
- The founders estimate admin work takes 20–30% of a seller's time. One customer had 17 tools stacked on a legacy CRM. — [Madrona podcast with Clarify founders, Aug 20 2025](https://www.madrona.com/autonomous-crm-how-clarify-is-reinventing-a-100b-category/) (investor content, 2025)
- Clarify release cadence, as reported by a search-engine summary of its Product Hunt pages (not opened directly): "Rep" (Dec 10 2025), "Prospecting" (Apr 1 2026, "prospect with a prompt and outbound in a click"), "Customer Relationship Agents" (Jun 24 2026).
  - Reviewers describe a toggle between fully autonomous and approve-before-acting. A commenter flagged the core risk of autonomous CRMs: "a confidently-wrong write — merging the wrong duplicate, enriching a lead from a stale source."
  — [Product Hunt: Clarify](https://www.producthunt.com/products/clarify-6) (unverified summary)

**HubSpot**
- HubSpot's Spring 2026 Spotlight (Apr 14 2026) added two sales features.
- *Smart Deal Progression*:
  - after each call it analyzes the transcript with the full deal history;
  - it suggests CRM updates, drafts a follow-up and surfaces action items, using "your pipeline definitions, deal stages, and forecasting logic".
- The updated *Prospecting Agent*:
  - flags buying signals (job postings, funding rounds, technology adoption);
  - "finds buying-committee contacts", filling gaps from connected third-party providers;
  - drafts outreach that reps "review and approve before sending";
  - costs $1 per recommended lead, with a 28-day trial.
- The Customer Agent costs $0.50 per resolution. — [HubSpot Spring 2026 Spotlight](https://www.hubspot.com/company-news/spring-2026-spotlight) (vendor; its 2x response-rate claim is "proprietary data")

**Salesforce**
- Agentforce pricing:
  - Flex Credits at $500 per 100k credits, with each action using 20 credits (≈$0.10 per action; voice actions 30);
  - or $2 per conversation;
  - Sales/Service add-ons at $150 per user per month;
  - Max Edition from $550 per user per month;
  - Agentforce User License $5 per user per month (needs Flex Credits).
  - The pricing page does not mention an SDR agent specifically. — [Salesforce Agentforce pricing](https://www.salesforce.com/agentforce/pricing/)

**Pipedrive**
- Pipedrive's AI table (Sep 3 2026):
  - on all plans: AI import assistant, AI-assisted report creation, Sales Assistant (beta), business-card scanner;
  - Premium and Ultimate only: AI email creation, AI notifications, email summarization (beta) and suggested replies (beta). — [Pipedrive AI support article](https://support.pipedrive.com/en/article/pipedrive-ai)
- A search summary of Pipedrive's product-updates page reported "Nova", a native conversation/meeting intelligence tool in beta (September 2026). Not opened directly. — [Pipedrive product updates](https://www.pipedrive.com/en/product-updates) (unverified)

**Twenty**
- Twenty (open source) is "The open alternative to Salesforce, designed for AI", with 61.4k GitHub stars.
- Stack: TypeScript, Nx, NestJS, BullMQ, PostgreSQL, Redis, React. — [GitHub twentyhq/twenty](https://github.com/twentyhq/twenty)
- Cloud pricing:
  - Pro $9 per user per month: Google and Microsoft email and calendar sync, marketplace apps for call recording and lead enrichment, custom data model, agentic workflows, about 100 AI tasks per member weekly;
  - Organization $39 per user per month: adds field- and row-level permissions and SSO;
  - Enterprise from $50k per year.
  - The core is free to self-host. — [Twenty pricing](https://twenty.com/pricing)

**Folk**
- Folk pricing per aggregators: about $30/$60/$100 per seat billed monthly, or $24/$48 annually. No free plan; 14-day trial. Its most common review complaint is that it is browser-only. — summarized by search from [Geekchamp](https://geekchamp.com/products/folk/) and [Outpace Daily](https://buttondown.com/outpacegtm/archive/folk-in-5-minutes/) (aggregators; confirm on folk.app)

**Practitioner views on AI features**
- One practitioner's list (2026) of AI features that earn their keep:
  - post-call autofill of CRM fields ("ROI visible within the first week");
  - AI call summaries (onboarding a new stakeholder to a long deal drops from about 30 to 3 minutes);
  - basic lead scoring and activity recommendations.
- The same author's overrated or risky list:
  - predictive deal scoring (misses current conditions and relationship dynamics; "one wrong call can erode trust in the whole platform");
  - generic AI email drafts (template-sounding, damage relationships);
  - AI coaching that flags behaviour without context.
  - The author's test: does it remove manual work reps already do, with an easy override and a measurable 30-day impact? — [DEV: CRM AI features — which ones earn their keep](https://dev.to/forgeflows/crm-ai-features-which-ones-actually-earn-their-keep-42d0) (individual practitioner)
- G2 (Apr 9 2026):
  - its central finding is that AI in CRM is only as good as the data;
  - Bain attributes up to 80% of the value to cleaning old or inaccurate data first;
  - about 45% of sales professionals use AI at least weekly, most often inside the CRM;
  - 74% find AI useful but warn against over-reliance;
  - the author recommends validating AI-suggested next steps and cross-checking AI forecasts. — [G2: State of AI in CRM 2026](https://learn.g2.com/state-of-ai-in-crm)
- A commonly repeated claim that "60–70% of marketed CRM AI features remain overhyped" names no source. — [LowCode Agency blog](https://www.lowcode.agency/blog/crm-ai-features-mostly-marketing) (**unsourced, do not rely**)

### Inferences
- The common core across Attio, Lightfield, Day AI, Clarify and HubSpot's Smart Deal Progression is the same loop:
  1. ingest email, calendar and transcripts;
  2. extract structured field values with an LLM;
  3. propose an update with provenance;
  4. a human approves, or it is auto-applied under a switch;
  5. keep an audit history.

  That is a pattern this codebase already uses for its assistant (proposal cards, auto-mode switch, per-field sources). The CRM can reuse it rather than invent a new one.
- Pricing has moved from per-seat to per-unit-of-AI-work: $1 per lead (HubSpot), about $0.10 per action (Agentforce), credit pools (Attio, Twenty), pay-when-the-agent-works (Clarify). A tenant-facing CRM later needs metering per tenant from day one. The existing `ai_usage` meter is the natural seam.
- For a one-founder, long-cycle sales motion, the features with the clearest return are:
  - automatic capture of every email and meeting onto the right company, person and deal;
  - a per-account summary and "what changed since last time";
  - post-meeting field extraction (MEDDPICC fields, next step, close date).

  Predictive deal scores have little to train on with few deals and are the most-criticized feature. They are low priority.
- Autonomous writes need provenance and a cheap undo, because the failure mode practitioners name is a confidently wrong write (wrong duplicate merge, stale enrichment).

### Gaps
- No independent (non-vendor, non-competitor) benchmark comparing AI-native CRMs. Day AI and Lightfield claims come from each other's or investors' pages.
- Exact credit costs per AI action in Attio (AI attribute run, enrichment, call recording) are not published on the pricing page.
- Clarify's 2026 launch dates, Pipedrive's Nova, and Folk's 2026 prices come from search-engine summaries, not pages opened directly (the search budget ran out before follow-up).
- No independent source on HubSpot "deal agents". The Spring 2026 page does not mention them.

## 2. A minimal data model for a light B2B CRM: Twenty's vs. Attio's

### Takeaway
Both converge on Company ↔ Person ↔ Deal/Opportunity, plus notes, tasks and an activity timeline, with user-definable custom objects and fields. Twenty is closer to a classic relational model: fixed standard objects, explicit join objects for messages and calendar events, polymorphic "target" tables that attach notes, tasks and messages to any record, and an Actor field type. Attio separates "objects" (facts about an entity) from "lists" (a process, whose entries carry process-specific attributes such as stage and owner). It also derives interaction data (last interaction, connection strength) from synced email and calendar.

### Cited Findings
**Twenty**
- Standard objects in the docs: Companies, People, Opportunities, Tasks, Notes. A Company has many People; an Opportunity belongs to a Company. Custom relations between any objects are allowed, including many-to-many. Custom objects get "the same first-class treatment as built-in ones, including API endpoints, views, permissions, and workflow triggers". — [Twenty docs: data model](https://docs.twenty.com/getting-started/core-concepts/data-model)
- Field types:
  - basic: Text, Number, Boolean, Date, Currency, Rating, Select;
  - composite: Address, Full Name, Links, Phones, Emails;
  - special: Relation, File Attachment, JSON, Actor (who created or modified).
  - System fields on every object: `id`, `createdAt`, `updatedAt`, `createdBy`, `position`. — [Twenty docs: data model](https://docs.twenty.com/getting-started/core-concepts/data-model)
- Synced emails and meetings are visible only on People, Companies and Opportunities ("the only objects where you can access synchronized emails and meetings"). The guide recommends a separate custom object (e.g. Products) for open-ended linked items. — [Twenty user guide: data model overview](https://docs.twenty.com/user-guide/data-model/overview)
- Twenty's server modules: `company`, `person`, `opportunity`, `task`, `note`, `timeline`, `messaging`, `calendar`, `connected-account`, `blocklist`, `contact-creation-manager`, `match-participant` (matching email/calendar participants to people and companies), `call-recording`, `workflow`, `dashboard`, `workspace-member`, `attachment`, and webhooks for messaging and connected-account sync. — [GitHub: twenty-server/src/modules](https://github.com/twentyhq/twenty/tree/main/packages/twenty-server/src/modules) (folder purposes inferred from names)
- Messaging standard objects: `message`, `message-thread`, `message-participant`, `message-thread-target`, `message-channel-message-association`, `message-channel-message-association-message-folder`. — [GitHub: messaging standard objects](https://github.com/twentyhq/twenty/tree/main/packages/twenty-server/src/modules/messaging/common/standard-objects)
- Calendar standard objects: `calendar-event`, `calendar-event-participant`, `calendar-event-target`, `calendar-channel-event-association`. — [GitHub: calendar standard objects](https://github.com/twentyhq/twenty/tree/main/packages/twenty-server/src/modules/calendar/common/standard-objects)
- A timeline activity type has a label, an optional icon and optional custom rendering. The same contract serves standard and custom objects. — [Twenty docs: timeline activity types](https://docs.twenty.com/developers/extend/apps/data/timeline-activity-types) (via search summary)

**Attio**
- Four components: objects, attributes, records, lists.
  - People and Companies are on by default. Deals, Users and Workspaces are optional standard objects; Users and Workspaces target product-led-growth businesses.
  - Attributes are either object attributes or list attributes. List attributes "exist only in that list", but their values attach to the underlying record and appear on its page and activity feed.
  - Example Company attributes: Company, City, Foundation date, Domains, Employee range.
  - In the example onboarding list, Owner and Stage are list attributes, while Last interaction is an object attribute. — [Attio help: Understanding Attio's data model](https://attio.com/help/reference/attio-101/attios-data-model/understanding-attio-data-model)
- Lists model processes, each row an *entry* corresponding to one record. A pipeline can be either the optional Deal object or a list of deals carrying extra list-only attributes. Records are "scoped to a single object". — [Attio developer docs: objects and lists](https://docs.attio.com/docs/objects-and-lists)
- Every object has `created_at`, `created_by` (an actor reference: the user or the API integration) and `record_id`. — [Attio docs: standard objects](https://docs.attio.com/docs/standard-objects)
- Attio derives "interactions and strength" (communication intelligence) from connected email and calendar, and creates "records from email and calendar" on all plans. — [Attio pricing](https://attio.com/pricing)

**Lightfield**
- Lightfield combines unstructured context with "flexible schemas". When the schema changes, historical data is re-analyzed and backfilled. — [Contrary Research: Lightfield](https://research.contrary.com/company/lightfield)

**The tenants' ERP (local codebase)**
- The connector's entity categories list `SalesOpportunities`, `Activities` and the setup tables `SalesOpportunitySourcesSetup`, `SalesOpportunityInterestsSetup`, `SalesOpportunityReasonsSetup`, `SalesOpportunityCompetitorsSetup`. So the ERP the tenants run already has a native opportunity object with sources, interests, loss reasons and competitors. — local file `/home/benataz02/dev/confire/packages/b1/src/categories.ts` (lines ~40–44, ~488–492)

### Inferences
A minimal model consistent with both tools, sized for Postgres:
- **`company`**: domain(s) as the natural match key, name, enrichment fields, owner.
- **`person`**: emails (many), company_id, role or title, LinkedIn URL.
- **`deal`**: company_id, pipeline_id, stage_id, amount, currency, close date, forecast category, owner, qualification fields as jsonb (MEDDPICC).
- **`deal_contact`**: deal ↔ person with a buying-committee role (economic buyer, champion, technical evaluator, user, blocker). This is the multi-threading map. Twenty and Attio do not ship it as a standard object; a custom join or list attribute would be needed there.
- **`pipeline` / `stage`**: ordered stages, exit criteria as data, default probability, `is_won`/`is_lost`.
- **Interaction tables, mirroring Twenty's split**:
  - `activity` (the polymorphic timeline row: type, occurred_at, actor, source, payload);
  - `message`, `message_thread`, `message_participant`, `calendar_event`, `event_participant`;
  - a `*_target` link table per kind to attach them to company, person and deal.
- **Work items**: `note`, `task` (both with targets).
- **Outreach**: `sequence` and `enrollment` (person × sequence, step, status, paused-on-reply).
- **Sync plumbing**: `connected_account` (per user, provider, token reference, sync cursor) and `blocklist` (domains or addresses never synced).

Further inferences:
- Attio's object-vs-list split maps naturally to "one company record, many processes" (prospecting list, deal pipeline, customer onboarding). For a single-founder CRM, a `stage` column on `deal` plus a separate `prospect_list`/`list_entry` covers it. Making every object a list member is a generalization that can wait (YAGNI).
- "Custom attributes" fit this codebase's convention of a jsonb document per record, validated against a per-tenant schema, as `config_model.definition` already does. Real columns are only needed where a list must filter or sort server-side.
- Twenty restricts synced-email visibility to People, Companies and Opportunities. That is a deliberate scope limit worth copying: attach messages only to those three.
- Because tenants' ERPs already hold opportunities and activities natively, a tenant-facing version must decide: write deals and activities to the ERP (source of truth, visible in the ERP client), keep them in the CRM's own Postgres, or mirror them. This choice is specific to this product.

### Gaps
- Field-level definitions of Twenty's messaging and calendar objects, and the exact rules of its contact-creation-manager (e.g. whether personal-domain senders are skipped), were not visible in the directory listings. Opening the TypeScript files would be needed.
- Attio's full attribute-type list and its algorithm for "connection strength" were not found.
- No public schema found for sequences/enrollments in either Twenty or Attio (sequences are a separate product category, e.g. Outreach and Salesloft).

## 3. Pipeline design for long-cycle, high-ticket B2B

### Takeaway
Best practice in 2026:
- stage exit criteria are buyer commitments, not seller tasks ("proposal sent" is a task; "committee agreed to review by Friday" is a gate);
- forecast category is a field separate from stage (Pipeline / Best case / Commit / Closed / Omitted);
- SPICED (Situation, Pain, Impact, Critical event, Decision) runs discovery, and MEDDPICC inspects large multi-stakeholder deals;
- a mutual action plan is shared with the buyer from late discovery on.

Buying groups are large: Forrester 2026 counts 13 internal stakeholders plus 9 external influencers; Gartner (2025) gives 5–16 people across up to 4 functions. Finance and procurement increasingly sit in the group. Benchmarks put mid-market software cycles at about 3–6 months. Win rates drop sharply once a deal ages past about 50 days. No source was found specific to SME manufacturers buying ERP-adjacent software.

### Cited Findings
**Qualification frameworks**
- MEDDPICC letters:
  - Metrics (measurable value);
  - Economic Buyer (final purchasing authority);
  - Decision Criteria;
  - Decision Process;
  - Paper Process (steps from decision to signature);
  - Implicate the Pain;
  - Champion (internal advocate with power and influence);
  - Competition (including internal build and do-nothing).
- How MEDDPICC maps to BANT: Budget→Metrics; Authority→Economic Buyer + Champion; Need→Implicate the Pain; Timing→Decision + Paper Process. BANT has no equivalent of Decision Criteria or Competition.
- Use BANT for high-volume, short deals; MEDDPICC for "six-figure deals, long cycles, multiple decision-makers"; or BANT at the top of the funnel and MEDDPICC from discovery to close. — [meddicc.com, Nov 18 2026](https://meddicc.com/meddicc-versus-other-qualification-frameworks-like-bant) (methodology vendor)
- SPICED (Winning by Design, 2012, built for recurring revenue):
  - Situation, Pain, Impact, Critical Event (a date that forces a decision), Decision (people, criteria, steps);
  - "MEDDIC explains what needs to happen in a deal, and SPICED shows how to make it happen";
  - use SPICED on every discovery call and MEDDIC for large multi-decision-maker deals before they reach the forecast;
  - SPICED has a single Decision letter and no letter for competition or procurement, so it scrutinizes committees less. — [Claap: MEDDIC vs SPICED, Mar 2026, updated Oct 2026](https://www.claap.io/blog/meddic-vs-spiced) (vendor blog)

**Stage exit criteria**
- Clari's buyer-commitment exit criteria:
  - Prospecting: ICP fit plus intent;
  - First touch: pain acknowledged, discovery call agreed;
  - Qualification: budget range confirmed, economic buyer named;
  - Needs analysis: business goal confirmed, champion identified;
  - Proposal: committee reviewed the proposal and agreed a decision timeline;
  - Objection handling: objections resolved and confirmed by the champion;
  - Close: contract signed, onboarding scheduled.
- Advice from the same article: criteria should be binary; "verify actions, not intentions"; watch for stalls (no next step, silent stakeholders); check the whole buying group, not only the champion. — [Clari: defining sales cycle stages (Dec 2021, updated Jun 26 2026)](https://prod.clari.com/blog/defining-and-improving-your-sales-cycle-stages-for-every-deal/)
- Prospeo's 2026 guide uses the same buyer-commitment rule:
  - Discovery exits when the prospect states the pain in their own words and buying roles are mapped;
  - Proposal exits on budget confirmed in writing, stakeholders aligned and timeline agreed;
  - Negotiation exits when legal or procurement review has started. — [Prospeo: Sales stages 2026](https://prospeo.io/s/sales-stages) (vendor guide)

**Forecast categories (2021 source, flagged as old)**
- Pipeline: early, unlikely to close this period.
- Best case: fully qualified, with a contract and closing plan, but work remains.
- Commit: about 90% expected to close. Before committing, check that the champion or contact can decide, the start date is confirmed, a mutual action plan exists, the buyer understands the purchase process, and there is a compelling reason to buy now.
- Closed: won or lost this period.
- Omitted: unqualified or dropped.
- Forecast categories answer "when and how much this period", separately from stages. — [Salesloft (ex-Clari) blog, Dec 20 2021](https://www.salesloft.com/resources/blog/defining-sales-forecast-categories-to-drive-reliable-revenue) (**2021**)

**Mutual action plans**
- A MAP is a shared buyer–seller document with a value summary, go-live date, milestones with owners and due dates, success criteria and resources. It starts from segment templates built on past winning deals.
- Outreach claims MAPs shorten cycles and improve forecasting but publishes no numbers. — [Outreach: how we use MAPs (Oct 2021, modified Jul 2026)](https://www.outreach.ai/resources/blog/how-were-using-mutual-action-plans-to-transform-enterprise-sales); [Salesforce: mutual action plan](https://www.salesforce.com/blog/mutual-action-plan/) (via search summary). No independent benchmark found.

**Buying committees**
- Forrester's 2026 research counts 13 internal stakeholders and 9 external influencers in a typical decision.
- Buying groups for purchases with genAI features average 14 members, versus 7 without.
- Gartner's latest public description (May 2025) is "five to 16 people across as many as four functions". The old "6–10" figure is no longer current.
- Procurement is a decision maker in 53% of cycles (Forrester 2026).
- Finance is involved in 46% of software decisions, up from 31% (G2 2026).
- 49% of software buyers say their CFO reversed an approved deal in the last 12 months (G2 2026).
- IT security review is the biggest post-selection delay for 39% of software buyers (G2, Jul 2026).
- More than 60% of business buyers use a trial, rising to 78% at $10M+ (Forrester 2026).
- Evaluation is the longest stage for 40% of software buyers (G2 2026).
  — [The Starr Conspiracy: B2B buying committee benchmarks (updated Oct 4 2026)](https://www.thestarrconspiracy.com/insights/benchmarks/b2b-buying-committee-benchmarks-2025) (secondary compilation of Forrester, Gartner, G2, Bain)
- Gartner, May 7 2025: "74% of B2B buyer teams demonstrate unhealthy conflict during the decision process" (press-release title; the page returned 403, so only the title is confirmed). — [Gartner press release](https://www.gartner.com/en/newsroom/press-releases/2025-05-07-gartner-sales-survey-finds-74-percent-of-b2b-buyer-teams-demonstrate-unhealthy-conflict-during-the-decision-process)

**Cycle lengths, conversion, win rates**
- Cycle length by segment: SMB about 1–3 months, mid-market 3–6, enterprise 6–12+. Mid-market software 3–6 months; enterprise software 9–18. Deals over $500k about 270 days. — [Apollo: sales life cycle, Mar 16 2026](https://www.apollo.io/insights/sales-life-cycle) (cites Landbase, Aexus, SalesO; undated)
- An unsourced ACV table: $50–100k about 120 days; $100–250k about 170; $250–500k about 220; over $500k about 270.
- Win-rate cliff: deals closed within 50 days win 47%; after 50 days, about 20% or lower (Outreach, *Sales 2025 Data Analysis*).
- Funnel conversion for manufacturing (FirstPageSage, 2017–2025): Lead→MQL 32%, MQL→SQL 29%, SQL→Opportunity 35%, SQL→Closed 26%. For B2B SaaS: 39%, 38%, 42%, 37%.
- Typical SaaS win rates are 20–30%. — [Prospeo: sales stages 2026](https://prospeo.io/s/sales-stages) (secondary; ACV table unsourced)
- Sales velocity = (number of opportunities × average deal value × win rate) ÷ cycle length in days. There is no universal benchmark; track your own baseline. — [Apollo: sales velocity formula](https://www.apollo.io/insights/sales-velocity-formula) (via search summary)

**CPQ and manufacturing**
- One study (Aberdeen, via a CPQ vendor) found CPQ cut the average sale from 4.68 to 3.42 months. Manual quote creation "upward of 10 business days". Engineering validation in manufacturing can add "weeks or even months". — summarized by search from DealHub and Epicor pages (vendor; Aberdeen figure likely pre-2025; **directional only**)

### Inferences
**Stages and their exit gates for a high-ticket, founder-led sale (stage names are the inference; each gate restates the cited practice):**

| # | Stage | Exit gate |
|---|---|---|
| 1 | Target | ICP fit (manufacturer, size band, the ERP in place) |
| 2 | Engaged | Reply or meeting accepted |
| 3 | Discovery | Pain in the buyer's words, Critical Event named, initial committee mapped (SPICED) |
| 4 | Solution fit / demo | Decision criteria and process known, champion identified |
| 5 | Pilot / proof of concept | Written success criteria and pilot end date agreed, economic buyer aware |
| 6 | Proposal | Committee reviewed, decision date agreed, MAP shared |
| 7 | Negotiation / paper | Procurement or legal engaged, Paper Process known |
| 8 | Closed won / lost | With a loss reason |

Further inferences:
- Forecast category is stored separately from stage, and Commit requires a MAP, which follows Salesloft's checklist.
- Exit criteria are stored as data per stage (a checklist bound to MEDDPICC fields). The UI blocks or warns on stage advance when the gate is unmet. LLM extraction from meetings and emails pre-fills the fields with sources, which is the "post-call autofill" practitioners value.
- A `deal_contact` role map, a "silent stakeholder" signal (committee members with no interaction in N days) and "days in stage vs. median" give a deal-health indicator. It is explainable and needs no training data, unlike the predictive scoring practitioners distrust.
- For SME manufacturers (20–500 employees), the cited data on finance and procurement involvement, CFO reversals and IT-security review delays suggests the committee will include the owner or managing director (economic buyer), sales management (users and champion), IT or the ERP partner (technical evaluator, security), and finance. This is an inference from general B2B data. No manufacturing-SME-specific source was found.
- Metrics a light CRM can compute from stage-change history alone:
  - stage-to-stage conversion;
  - median days in stage;
  - cycle length (created→won);
  - win rate by source;
  - sales velocity;
  - pipeline coverage.

  All need a `deal_stage_history` table (from_stage, to_stage, at). A status column alone is not enough.
- The "win-rate cliff at about 50 days" comes from a high-velocity SaaS dataset. For a cycle that is long by nature, a deal's age should be compared with its own stage medians, not a fixed threshold.

### Gaps
- No source on typical cycle length or buying committee for SME manufacturers buying software that sits beside their ERP, nor any Spain-specific B2B buying data. The search budget was exhausted before targeted searches. This should be filled from the founder's own deal history.
- No independent (non-vendor) evidence that MAPs raise win rates. The Outreach article has none.
- The Forrester and Gartner primary reports were not accessible (Gartner 403). Committee figures come via a secondary compilation.
- No current (2025–2026) primary source on forecast categories. The Salesloft definition is from 2021. Microsoft Dynamics, Oracle and HubSpot docs on forecast categories appeared in results but were not opened.
- No sourced guidance on running a pilot or POC as a pipeline stage beyond Forrester's trial-usage statistic.

## 4. Email and calendar sync realities: Gmail restricted scopes and CASA, Microsoft Graph consent, aggregators, notetaker APIs, EU consent

### Takeaway
Reading Gmail content or metadata from a server requires a restricted scope. Google's restricted-scope verification plus a CASA security assessment are then required, revalidated every 12 months. Google's own figures are 2–3 weeks for tier 2 and $500–$4,500 in assessor fees; a forum post reports a $540/yr TAC Security tier-2 rate. Microsoft is easier: delegated Mail.Read, Mail.Send and Calendars.Read need no admin consent by default, though tenants may restrict user consent to verified publishers.

Aggregators can carry the Google burden:
- Unipile's default OAuth app needs no Google project or verification (€5 per account per month, €49 minimum);
- Nylas offers a CASA-verified shared app, but only on the annual Pro plan with the Accelerator add-on, or Enterprise;
- Aurinko costs $1–2 per account.

Recall.ai records meetings at $0.50 per hour plus $0.15 per hour for transcription. In Spain, the AEPD (April 2026) requires all participants to be informed before recording, a visible indicator, and per-recording consent where consent is the basis. "By joining you consent" is invalid.

### Cited Findings
**Google**
- "If you store or transmit restricted scope data on servers, then you need to complete a security assessment". This also applies to apps that access data through a third-party server.
- Verification "can potentially take several weeks"; brand verification takes 2–3 business days.
- Apps must be reverified and reassessed "at least every 12 months after your assessor's Letter of Assessment (LOA) approval date".
- Exceptions: personal use (few users, all known to you), dev/test/staging, service-owned data, and internal-only Workspace apps. — [Google: restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- CASA follows the App Defense Alliance framework, at assurance level AL1 or AL2 by risk. "All applications must be revalidated every year." The level can rise as the user base grows. — [Google Cloud help: CASA](https://support.google.com/cloud/answer/13465431?hl=en)
- "The security assessment can take 2-3 weeks for tier-2 applications and 4-6 weeks for tier-3 applications", with "fees payable to the third-party assessor, ranging from $500 to $4,500 USD." — [Google developers: app verification (Health API page, same process)](https://developers.google.com/health/app-verification?hl=en)
- A Google email quoted in a forum says Google negotiated a discounted tier-2 CASA rate with TAC Security of $540 per year, and that tier-2 self-scan is no longer offered. — [Google Apps Script community thread (May 2024 / early 2025)](https://groups.google.com/g/google-apps-script-community/c/XgsHT2Fr7u8) (**secondhand forum quote, 2024–25**). Higher estimates ($10k+, $15–75k) appear in forums and an undated vendor blog (via search summary; unreliable).
- `gmail.metadata` (headers and labels, no body) is also classified as restricted. `gmail.readonly` and `gmail.modify` are in the same tier, so choosing metadata-only narrows access but does not avoid the review. — [Google: Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) (via search summary)

**Nylas**
- Requesting only `gmail.send`, `gmail.labels`, Calendar and Contacts scopes avoids the security assessment (verification only).
- The "Nylas Google Shared App" lets users "authenticate through a Google Cloud project that has already passed OAuth verification and CASA". Nylas handles renewals.
  - The consent screen then shows "Nylas".
  - Custom hosted-auth hostnames are not supported.
  - Switching later forces users to re-authenticate.
  - It is available on the annual Pro plan with the Accelerator add-on, or as an Enterprise add-on. — [Nylas: Google verification & security assessment guide](https://developer.nylas.com/docs/provider-guides/google/google-verification-security-assessment-guide/)
- Nylas pricing (page reviewed Nov 19 2026):

  | Plan | Base / mo | Included accounts | Extra account (email+calendar / calendar-only) | Notetaker hours incl. | Extra notetaker hour |
  |---|---|---|---|---|---|
  | Free | $0 | 5 | — | 5 | — |
  | Essentials | $15 | 10 | $2.25 / $1.70 | 10 | $0.80 |
  | Pro (monthly) | $49 | 25 | $2.00 / $1.50 | 70 | $0.70 |
  | Pro (annual) | $43 | 25 | $1.75 / $1.35 | 70 | $0.65 |
  | Enterprise | custom | — | — | — | — |

  — [Nylas pricing](https://www.nylas.com/pricing/)

**Unipile**
- "By default, your integration uses Unipile's OAuth credentials, included in the per-account price". Customers "don't need to create your own Google Cloud project or go through Google's verification process" for Gmail and Google Calendar in production.
- An own app is only for a white-label consent screen, and that path needs a security assessment.
- The doc does not cover Microsoft. — [Unipile developer docs: Google OAuth](https://developer.unipile.com/docs/google-oauth)
- Unipile pricing:
  - €49 per month for up to 10 linked accounts, then €5.00 (11–50), €4.50 (51–200), €4.00 (201–1,000), €3.50 (1,001–5,000), €3.00 (5,001+) per account per month;
  - covers LinkedIn, WhatsApp, Instagram, Messenger and Telegram, plus Gmail, Outlook, IMAP and Google/Outlook calendars;
  - one Gmail account with email and calendar counts as one account;
  - unlimited API calls, post-paid on the peak count, 7-day trial. — [Unipile API pricing](https://www.unipile.com/pricing-api/) (no effective date shown)

**Aurinko**
- Billed per *active* account (over 10 API calls or 1 MB in the month):
  - Unified API (one of calendar, contacts or tasks): $1;
  - Email (non-IMAP) or CRM: $1.50;
  - Full Platform including IMAP: $2 per account per month;
  - no minimum listed. — [Aurinko billing FAQ](https://docs.aurinko.io/faq/how-does-aurinko-billing-work)

**Microsoft**
- Graph permissions:

  | Permission | Admin consent required (application) | Admin consent required (delegated) |
  |---|---|---|
  | Mail.Read | Yes | No |
  | Mail.ReadBasic | Yes | No |
  | Mail.Send | Yes | No |
  | Calendars.Read | Yes | No |
  | Calendars.ReadWrite | Yes | No |

  — [Microsoft Graph permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference)
- "By default, all users are allowed to consent to applications for permissions that don't require administrator consent… a user can consent to allow an app to access their mailbox". Microsoft recommends allowing user consent only for apps from a verified publisher. Apps that require user assignment always need admin consent. — [Microsoft Entra: configure user consent (updated Aug 4 2026)](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-user-consent)
- From community threads (anecdotal): cross-tenant mailbox access requires a multi-tenant app registration, and publisher verification "can be a blocker". Some mailboxes return `MailboxNotEnabledForRESTAPI` even with consent, which no app setting fixes. — [Microsoft Tech Community thread](https://techcommunity.microsoft.com/discussions/officegraph/getting-403-unauthorized-on-graph-api-mail-access-school-project-with-consent-gi/4425817); [Microsoft Q&A](https://learn.microsoft.com/en-us/answers/questions/5842949/mailboxnotenabledforrestapi-error-in-multi-tenant)

**Recall.ai**
- Pay-as-you-go is $0.50 per recording hour (down from $0.70) for both the meeting-bot API and the desktop recording SDK, with no platform fee.
- Built-in transcription $0.15 per hour. Storage free for 7 days, then $0.05 per hour per 30 days. Calendar API free. Volume discounts on Launch and Enterprise.
- Published Mar 10 2026, updated Sep 14 2026.
- The page does not state an EU data region. — [Recall.ai: new pricing for 2026](https://recall.ai/blog/new-recall-ai-pricing-for-2026)

**AEPD (Spain), April 20 2026**
- The organisation adopting AI transcription is the controller, even with a third-party tool. Due diligence on providers continues through the lifecycle.
- Consent, where used, "must be specific to each recording activity". In PS/00342/2023 the AEPD rejected the warning that attendees who join "give their consent".
- Information under GDPR Arts. 12–14 must reach all participants *before* the session, including retention periods for audio and transcript.
- It recommends a visible, active indicator (on-screen notice or tone) for the whole recording, and automatic stop when the activity ends.
- Rectification (Art. 16) applies to mis-attributed statements: "A transcription is not a neutral text; it is a representation attributed to a specific individual". — [AEPD blog: AI Voice Transcription (II), 20 Apr 2026](https://www.aepd.es/en/press-and-communication/blog/ai-voice-transcription-ii-accountability-rights-and-transparency)

**Mayer Brown, June 3 2026 (EU points)**
- A GDPR lawful basis is needed. Health discussions are special-category data needing explicit consent, and member-state law may require consent even where the GDPR does not.
- Under the EU AI Act, use for recruitment or for monitoring or evaluating employees may be high-risk. AI-literacy duties apply regardless.
- Works councils may need to be involved.
- Recommended controls:
  - classify meetings into tiers;
  - give notice before recording and keep consent logs;
  - contractually bar vendors from training on recordings;
  - set retention limits with automatic deletion;
  - require human review of summaries before material decisions. — [Mayer Brown: AI notetakers](https://www.mayerbrown.com/en/insights/publications/2026/06/ai-notetakers-productivity-tool-or-emerging-legal-risk)
- A Bavarian regulator (BayLDA) reportedly prefers legitimate interest (Art. 6(1)(f)) over consent for employee-meeting recordings, because consent is often not free in employment. — via search summary of [heydata](https://heydata.eu/en/magazine/balancing-trust-and-control-how-to-make-ai-recorded-online-meetings-gdpr-compliant) and similar (**secondary, not verified**)

### Inferences
- **Build vs. buy on Gmail.** A multi-tenant SaaS that syncs Gmail server-side faces an annual CASA cycle. Google cites assessor fees of $500–$4,500 and 2–6 weeks, plus several weeks of verification and engineering time. Unipile's default app removes that entirely, at €5 per account per month with Unipile's name on the consent screen. Nylas's shared app does too, but needs an annual Pro plus Accelerator commitment.
  - For a founder-only CRM, the cheapest path is Google's "internal use only" or "personal use" exception: the founder's own Workspace, an Internal user type, no verification.
  - Verification becomes necessary only when tenants connect their own Gmail.
- **Microsoft 365 is the lower-friction provider.** The repo already runs a Microsoft delegated code flow with PKCE for document mail (per CLAUDE.md: Settings → Email, `document_mail`, encrypted refresh token). Mail.Read and Calendars.Read are delegated, user-consentable permissions, so the same app registration can be extended. Target tenants that restrict consent to verified publishers will need publisher verification or an admin-consent link.
- **Manufacturers' mail stack.** Spanish SME manufacturers on an on-prem ERP plausibly skew toward Microsoft 365 or on-prem Exchange more than Google Workspace. This is an inference to verify with tenants. If true, Graph-first and Google later (via an aggregator) is the low-cost order.
- **Metadata-only does not save Google's review** (`gmail.metadata` is also restricted). The only Google scopes that avoid CASA are send, labels, calendar and contacts. So "calendar-only capture plus sending" is possible without CASA; reading replies is not.
- **Meeting recording in Spain and the EU.** A bot that joins calls with buyers (external parties) needs:
  - advance notice to all participants, e.g. in the calendar invite;
  - a visible in-call indicator;
  - a documented legal basis (legitimate interest with a balancing test, or per-meeting consent);
  - stated retention;
  - a way to correct transcripts.

  "Joining implies consent" is explicitly rejected by the AEPD. Recall.ai's lack of a stated EU region is a residency question to settle before use with EU buyers.
- **Cost at founder scale is trivial** (e.g. 40 recorded hours a month ≈ $26 at Recall's $0.50 + $0.15 rates). Compliance and consent UX, not price, are the constraint.

### Gaps
- No current official CASA price list. The $540 TAC Security figure is a 2024–25 forum quote, and Google's $500–$4,500 range comes from its Health API verification page.
- Not confirmed whether CASA (vs. verification only) applies to an app whose tokens are held by an aggregator's verified project, beyond Nylas's and Unipile's own statements.
- No source found on whether Unipile or Aurinko offer a Microsoft multi-tenant app their customers can use without publisher verification.
- No Spanish-law-specific source on one-party vs. all-party consent for recording business calls. The AEPD part I post (legal basis) was not located before the search budget ran out.
- Recall.ai's EU data residency was not confirmed.

## 5. CRM embedded inside vertical SaaS: examples, and what customers expect from a built-in CRM

### Takeaway
The established pattern is the ERP-embedded CRM: Acumatica, Epicor, IFS, IQMS, Dynamics, NetSuite CRM+, SAP ByDesign and S/4HANA. Its value is shared master data (customers, products, prices) and deep order-to-cash integration, at the cost of fewer features than best-of-breed CRMs. Vertical tools such as Jobber ship a "CRM" that is client records, communication history, quotes with automated follow-ups and lead tagging, often without explicit pipeline stages. Evidence on what vertical-SaaS customers *expect* from a built-in CRM is thin.

### Cited Findings
- Embedded CRM is software "built-in to an ERP software" that usually cannot be used standalone. Its sales, marketing and service functions are part of order-to-cash. It shares master data for customers, products and prices, uses one UI and database, and integrates deeply with invoicing, "though it typically has fewer features than best-of-breed standalone tools". Examples: Acumatica, Epicor, IFS, IQMS, Microsoft Dynamics 365 / NAV, NetSuite CRM+, SAP Business ByDesign, SAP S/4HANA. — [Wikipedia: List of embedded CRM systems](https://en.wikipedia.org/wiki/List_of_embedded_CRM_systems)
- Jobber's built-in CRM (field-service vertical SaaS):
  - client profiles searchable from office and field;
  - stored email and text history, including automated notifications;
  - quotes with automated quote follow-ups;
  - lead tagging separate from active clients;
  - automated client updates.
  - The page describes no pipeline stages and no general automation builder. — [Jobber: CRM features](https://www.getjobber.com/features/crm/)
- Stripe (May 11 2026) on vertical SaaS adding adjacent products (financial ones, not CRM): platforms with embedded financial products see 11% lower annual churn, and multi-product platforms grow revenue 49% faster than software-only peers. Median payments adoption rose from 27% (2024) to 40% (2025). — [Stripe: vertical SaaS insights 2026](https://stripe.com/blog/vertical-saas-insights-sessions-2026) (about adjacent modules in general, not CRM)
- Vertical platforms such as ServiceTitan, Guidewire and Veeva became the system of record in their industries. Forrester distinguishes horizontal, lightweight and "deeply vertical" CRM, the last providing "end-to-end scripted industry processes" (e.g. manufacturing CRM tracking projects, schedules, equipment). — via search summary citing [TechTarget](https://www.techtarget.com/news/What-is-vertical-SaaS/847395/) (**secondary, page not opened; the Forrester taxonomy is unverified**)
- The tenants' ERP already exposes native sales opportunities and activities (with sources, interests, loss reasons and competitors setup tables) through its API. — local `/home/benataz02/dev/confire/packages/b1/src/categories.ts`

### Inferences
- **What a built-in CRM can offer that a standalone one cannot.** For a quoting tool used by manufacturers, the differentiator is the ERP-embedded advantage applied to the quote:
  - shared customer master (business partners);
  - quotes and orders on the deal timeline;
  - automatic follow-up on sent quotes (Jobber's most concrete CRM feature);
  - win/loss tied to the actual quotation.

  Breadth to rival HubSpot is not the point. This matches the existing timeline and document-chain infrastructure in this codebase.
- **What tenants will likely expect at minimum**, inferred from Jobber and the embedded-CRM definition:
  - one customer record shared with the ERP (no double entry);
  - every quote, email and meeting on it;
  - follow-up reminders on open quotes;
  - a simple pipeline;
  - loss reasons.

  Mapping deals to the ERP's native opportunity object, which already has stages, loss reasons and competitors, could let tenants see the pipeline in the ERP client too.
- The Stripe data argues that adjacent modules increase retention in vertical SaaS generally. That supports the "feature for tenants later" plan, but it is not CRM-specific evidence.

### Gaps
- No survey or practitioner source found on what customers of vertical SaaS expect from a built-in CRM. The search budget ran out before searches on ServiceTitan, Procore, Toast or manufacturing-specific examples.
- No example found of a CPQ/quoting vendor that ships an embedded CRM, nor data on adoption of embedded vs. integrated (HubSpot/Salesforce sync) CRM among manufacturers.
- How much SME manufacturers actually use their ERP's native opportunity module is unknown. It should be checked against real tenant data.
