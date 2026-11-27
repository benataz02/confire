# B2B contact and company data enrichment (Spain/EU, programmatic use), November 2026

Scope: the providers, methods, accuracy, prices and terms an in-house CRM (TypeScript, Postgres, Claude) would use for automatic enrichment, LLM web research included. Research date: 2026-11-23.

Method notes for the report writer:
- **Most pricing and comparison pages in this space are written by competitors** (prospeo.io/s/…, fullenrich.com/content/…, leadmagic.io/blog/…, pipeline.zoominfo.com/…, tomba.io/blog/…). Where I could, I fetched each vendor's own pricing page or docs and cite those. Figures from competitor pages are labelled as such.
- **Every accuracy benchmark found was run by a vendor that is also ranked in it.** They are labelled that way below.
- **The web-search budget ran out partway through.** I could not run the planned searches on the CNIL sanction of Kaspr, LinkedIn's actions against data vendors, Lusha's decay study, Orbis pricing, Registradores' API and identity-resolution practice. Those are listed under Gaps.

---

## 1. Waterfall enrichment vs single sources: coverage and accuracy for Spain/EU emails and phones; GDPR posture

### Takeaway
Waterfalls (FullEnrich, BetterContact, Clay) find the most addresses. They also carry the error rate of their weakest provider, so their output still needs its own verification step. No benchmark reports Spain separately. The two 2026 benchmarks with European samples are both vendor-run and disagree sharply with each other. The only way to know Spanish coverage is a paid test on a few hundred real Spanish manufacturing contacts. On GDPR, Dropcontact (no contact database, EU processing) and Cognism (Art. 14 notices, do-not-call screening) have the clearest public positions. Spanish law (LSSI art. 21) limits what can be done with a found email far more than any vendor's posture does.

### Cited Findings
**How waterfalls work and what they cost**
- FullEnrich: "Waterfall enrichment across 20+ sources". Credits are charged per *found and verified* data point: work email 1, personal email 3, mobile 10, landline 0, failed lookup 0. The page says "Real-time lookups, no stored contact database". API and an MCP server come with every tier, the free trial included. Page last updated July 2026. — [FullEnrich pricing](https://fullenrich.com/pricing.md)
- BetterContact charges "per valid data point returned, not per API call and not per provider tried". An undeliverable or not-found lead consumes nothing. Catch-all emails are charged when catch-all verification is off; with it on, only `catch_all_safe` results are charged. — [BetterContact API docs: credits](https://doc.bettercontact.rocks/api-reference/credits.md)
- BetterContact API behaviour that matters for a build:
  - Submissions are **not idempotent**: "a retried POST that succeeded creates a second request and consumes credits again".
  - When the balance hits zero mid-request, the request goes `on_hold` and resumes after a top-up.
  - Results come back asynchronously, polled or by webhook.
  — [BetterContact API docs](https://doc.bettercontact.rocks/api-reference/credits.md)
- Clay's own guidance: "The more private API keys you use, the fewer data credits you'll spend per record". Bring-your-own-key is possible for both data providers and AI models. — [Clay plans and billing](https://university.clay.com/docs/plans-and-billing); [Clay AI pricing](https://university.clay.com/docs/ai-pricing)
- Apollo now sells waterfall enrichment too: a phone waterfall "typically uses 8–25 credits" and an email waterfall "1–4 credits". Page updated 2026-11-17. — [Apollo API pricing](https://docs.apollo.io/docs/api-pricing.md)
- FullEnrich claims an "~80% find rate — vs 50-60% from any single source". This is vendor marketing; a reviewer notes that BetterContact's similar ~80% figure is likewise not independently verified. — [FullEnrich guide](https://fullenrich.com/content/waterfall-enrichment) via search; [Hackceleration comparison](https://hackceleration.com/labs/compare/fullenrich-vs-bettercontact)

**Benchmark A: Dropcontact Email Finder Benchmark (vendor-run)**
- Study design:
  - "Conducted and entirely funded by Dropcontact", authored by its CEO; page updated February 2026.
  - 20,000 randomly sampled contacts: 9,800 US, 9,700 Europe (2,500 of them France), 500 rest of world.
  - Inputs were first name, last name and company name.
  - **Real emails were sent** to every address found, and hard bounces were counted.
  - No Spain split. Dataset not published.
  — [Dropcontact benchmark](https://www.dropcontact.com/email-finder-benchmark)
- Results, given as real (usable) rate / overall error. Overall error = hard bounces + wrong company domain.
  - Dropcontact 54.9% / 1.9%
  - FullEnrich 48.3% / 15.3% (highest raw find rate, 57.0%, but 11.7% wrong-domain)
  - GetEmail 48.4% / 27.1%
  - Anymail Finder 41.3% / 25.4%
  - Enrow 40.9% / 8.1%
  - Findymail 39.9% / 6.2%
  - BetterContact 37.2% / 11.2%
  - Hunter 32.5% / 16.4%
  - Icypeas 31.6% / 6.8%
  - LeadMagic 22.6% / 15.9%
  — [Dropcontact benchmark](https://www.dropcontact.com/email-finder-benchmark)
- Europe-only real rates in the same study:
  - Dropcontact 57.0%, GetEmail 48.6%, FullEnrich 48.4%
  - Anymail 40.3%, Enrow 40.2%, Findymail 38.7%, BetterContact 36.3%
  - Datagma 34.5%, Hunter 29.9%, Icypeas 29.9%, LeadMagic 20.0%
  - The page's own figures do not fully reconcile: its formula for the real rate does not reproduce the printed numbers.
  — [Dropcontact benchmark](https://www.dropcontact.com/email-finder-benchmark)

**Benchmark B: Anymail Finder Email Finder Benchmark 2026 (vendor-run, verifier-based)**
- Study design:
  - Published 23 June 2026.
  - 5,000 decision-makers from Sales Navigator: about 2,570 US, 810 UK, 810 France, 810 Germany. **No Spain.**
  - Each returned email was checked by three verifiers (BounceBan, ZeroBounce, MillionVerifier), passing on 2-of-3 consensus; BounceBan alone decided catch-alls.
  - **No live send.** About a third (36%) of the sample sat on catch-all domains.
  — [Anymail Finder benchmark](https://anymailfinder.com/email-finder-benchmark)
- Results, given as coverage / false positives:
  - FullEnrich (waterfall) 87.1% / 4.0%
  - Anymail Finder 86.4% / 0.9% (the publisher)
  - GetProspect 71.2% / 3.0%
  - Findymail 70.9% / 3.3%
  - Dropcontact 69.4% / 5.1%
  - Apollo 68.1% / 6.5%
  - Hunter 57.6% / 9.3%
  - Icypeas 49.0% / 0.5%
  - Prospeo 45.2% / 3.7%
  - Clay and LeadMagic were excluded.
  — [Anymail Finder benchmark](https://anymailfinder.com/email-finder-benchmark)

**Other European figures**
- Clay publishes a "best European work email finder by country" leaderboard (2025). The fetched page showed per-provider quality/coverage figures but no readable country labels, so no Spain ranking could be read. — [Clay data test](https://www.clay.com/data-tests/best-european-work-email-finder-by-country-2025)
- Cognism (vendor claims):
  - Coverage: "Strongest coverage in UK, DACH, Benelux, Nordics, France & Spain"; "over 200M European contacts"; ">90% coverage of director-level and above contacts in the EU".
  - Data quality: "30-day data refresh rates". Diamond Data (phone-verified mobiles) "gives you 3x higher connect rates".
  - Compliance: screening against "16 Do Not Call registries" (Spain not named; another section says 15) and "Article 14 notifications for all data subjects".
  - No Spain-specific figures. Page updated 23 Oct 2026.
  — [Cognism EMEA data](https://www.cognism.com/emea-b2b-data)
- Kaspr is commonly described as strongest on European phone numbers. Its own pricing page gives phone add-on credits at €0.20–€0.35 each. — [Kaspr pricing](https://www.kaspr.io/pricing); coverage claim from [Kaspr review (third-party)](https://pipeline.zoominfo.com/sales/kaspr-review) via search

**GDPR posture and Spanish law**
- Dropcontact's pricing FAQ says it "does not use any contact databases" and works "exclusively with algorithms". Its enterprise CRM suite states "Processing is performed exclusively by our own native algorithms on EU-based servers". It charges only on success ("In case an email is not found… it will be re-credited") and claims "99% validity". — [Dropcontact pricing](https://www.dropcontact.com/pricing)
- In Spain, the AEPD treats commercial email under **LSSI art. 21**:
  - The art. 21.2 exception covers prior contractual relationships and similar products only. — [AEPD reposición 00187/2015](https://www.aepd.es/es/documento/reposicion-00187-2015.pdf)
  - Art. 21 admits no tacit consent. — [AEPD informe 2018-0164](https://www.aepd.es/es/documento/2018-0164.pdf)
  - A breach of art. 21.1 is "leve", with fines up to €30,000. — [AEPD PS/00255/2021](https://www.aepd.es/documento/reposicion-ps-00255-2021.pdf)
- Law-firm view (Fieldfisher; read from a search snippet, the page refused fetching): the AEPD treats art. 21 LSSI as a special rule that prevails over the LOPDGDD. Art. 19 LOPDGDD (business contact data) does not legitimise B2B marketing, so consent becomes the general rule for B2B email too. — [Fieldfisher](https://www.fieldfisher.com/es-es/locations/spain/insights/bases-datos-empresariales)
- **Platform risk for LinkedIn-derived data:** Proxycurl (a LinkedIn-profile API) shut down on 4 July 2025 under a settlement with LinkedIn, which had sued it in January 2025. — [Proxycurl shutdown post](https://nubela.co/blog/goodbye-proxycurl/)

### Inferences
- **The two benchmarks measure different things and rank tools very differently.** Dropcontact's counts addresses that survived a real send; Anymail's counts addresses a verifier panel accepted. For example, Dropcontact scores 54.9% in its own test and 69.4% in Anymail's, and Anymail scores 41.3% with 25% error in Dropcontact's test against 86.4% with 0.9% false positives in its own. Each publisher wins its own test. Neither should be treated as ground truth for Spanish SMEs.
- **Waterfalls buy coverage at the cost of more wrong-domain and bounce errors.** In the send-based test FullEnrich had the most raw finds and 11.7% wrong-domain. The CRM should (a) resolve the company domain itself before asking for any email, and (b) re-verify every waterfall result with an independent verifier before a send.
- **For Spanish 20–500-employee manufacturers, generic patterns (info@, comercial@) and catch-all domains are likely common.** That argues for a domain-first, pattern-plus-verification approach (Dropcontact-style, or a cheap finder plus a verifier) before paying 10 credits for a mobile.
- **Phones may be worth little for cold outreach in Spain.** DNC screening that names no Spanish registry, plus unresolved telecom-law questions (see Gaps), make phone enrichment a low priority until legal advice says otherwise.
- **Spain's LSSI reading changes what "lead prospecting" can mean in a CRM shipped to Spanish tenants.** A found email cannot be assumed to be lawfully mailable. The CRM should record, per contact, the lawful basis or consent and its source (form, event, existing customer), and not just the address.

### Gaps
- No Spain-only (or Iberian) email or phone coverage benchmark, independent or vendor-run, was found. Clay's country leaderboard could not be read per country.
- CNIL's reported sanction of Kaspr (about €240k, late 2024, over LinkedIn-sourced contact data) and LinkedIn's reported 2025 actions against Apollo and Seamless pages could not be verified: search budget exhausted, and the guessed CNIL URL returned 404.
- Spain's telecom-law regime for unsolicited commercial calls (prior-consent rules introduced by the 2022 General Telecommunications Law, and whether they cover B2B numbers) was not researched. This needs a Spanish legal source.
- Other EU countries' B2B email rules (e.g. France's opt-out regime for professional addresses) were not researched.

---

## 2. APIs and pricing for programmatic use; rate limits; terms on storing and reselling enriched data

### Takeaway
Self-serve APIs now cost roughly:

| Item | Typical cost |
|---|---|
| Verified work email | about $0.01–$0.06 (more on entry plans) |
| Mobile number | about $0.10–$0.60 |
| Person or company profile | about $0.03–$0.38 |

Most vendors charge only on a successful find, and several now ship MCP servers. The binding constraint for a CRM later offered to customers is the **terms**, not the price. Apollo's API licence is internal-use only, and integrating it into your own product needs Apollo's approval. Third-party data resold through Firecrawl may not be made available outside your organization, including through a product feature or an AI agent's output. PDL bars resale. OpenCorporates' self-serve plans are a notable exception: they allow "internal and external use".

### Cited Findings
**Per-unit prices (vendor pages unless marked)**
- **FullEnrich**:
  - Pro starts at $29/month for 500 credits ($0.058 each) and falls to $3,500/month for 100,000 ($0.035). Annual plans go down to $0.032/credit.
  - Work email = 1 credit; mobile = 10 credits, i.e. about $0.32–$0.58 per mobile found.
  - Unused credits roll over 3 months (monthly plans) or 12 months (annual).
  — [FullEnrich pricing](https://fullenrich.com/pricing.md)
- **BetterContact**: 1 credit per verified email and 10 per verified mobile; Starter $15/month for 200 credits, Pro $49/month for 1,000. Enterprise from $799/month, with bring-your-own provider keys. Rate limit reported as 60 requests/min. — [Competitor page](https://pipeline.zoominfo.com/sales/bettercontact-pricing) via search (third-party); credit rules confirmed in [BetterContact docs](https://doc.bettercontact.rocks/api-reference/credits.md)
- **LeadMagic**:
  - Plans start at $99/month for 5,000 credits (~$0.02/credit), "from $0.007/credit" on high annual tiers.
  - Email finder costs nothing on a miss. Validation costs 0.25 credit for a conclusive result, and unknowns are free.
  - Email-finder rate limits run from 300 RPM (Basic) to 1,500 RPM (Ultimate). A 429 consumes no credits.
  — [LeadMagic API pricing](https://leadmagic.io/pricing/api)
  - A mobile costs 5 credits (from the pricing page as quoted in search results). — [LeadMagic pricing](https://leadmagic.io/pricing/api) via search
- **Apollo**:
  - People enrichment costs "1-9 credits" (1 for demographics/email, +8 if a mobile is returned); company enrichment 1 credit; phone validation 8 credits; email validation up to 1.
  - Rate limits "vary by endpoint and your Apollo plan" and return 429 when exceeded.
  — [Apollo API pricing](https://docs.apollo.io/docs/api-pricing.md)
  - Seats are reported at $49/$79/$119 per month (annual) for Basic/Professional/Organization. — [Third-party](https://pipeline.zoominfo.com/sales/apollo-pricing) via search
- **ZoomInfo**:
  - The self-serve GTM AI (gtm.ai) charges $0.38 per data credit at the $1,000 spend tier, where "1 credit = one company, contact, or intent record enriched or exported".
  - AI credits are $0.05 each. Signup includes 1,000 free data and AI credits, and MCP/API/CLI access is free.
  - Credits expire after 12 months. "Records Under Management" (Enterprise) means a record is not re-charged for 12 months.
  — [gtm.ai pricing](https://gtm.ai/pricing)
  - The full platform is reported at about $15k/yr upward, and its API near $50k/yr. — [Third-party](https://crustdata.com/reviews/zoominfo) via search
- **People Data Labs**: Pro "Starting at $98/mo" for "as few as 350 credits/mo" (≈$0.28/record). On the free tier contact data is obfuscated. — [PDL person pricing](https://www.peopledatalabs.com/pricing/person)
  - A bulk-data licence is annual; the customer may use the data "in any way as long as it is compliant with" the Acceptable Data Use Policy. — [PDL data license docs](https://docs.peopledatalabs.com/docs/data-license.md)
- **Through Firecrawl's third-party data access ("Alexandria", prices checked 3 Nov 2026)**, per call on the Standard plan:

  | Provider and call | Cost per call |
  |---|---|
  | Apollo person match / enrichment / company tools | ≈$0.03 |
  | PDL person enrichment | ≈$0.059 |
  | FullEnrich work email | ≈$0.03 |
  | FullEnrich mobile | ≈$0.30 |

  Misses are mostly unbilled. — [Apidog article](https://apidog.com/blog/firecrawl-alexandria-pricing/) (third-party)
- **Hunter**:
  - Outreach plans run from Starter €49/month (€34 annually) with 2,000 credits to Scale €299/month with 25,000.
  - 1 credit per email found and 0.5 per verification; nothing is charged on a miss. Repeat searches count once per billing period, and credits don't roll over.
  - API-only "Data Platform" access is sold as bundles, e.g. **$6,500** for 1,000 Search + 200,000 Verification credits, usable for 12 months.
  — [Hunter pricing](https://hunter.io/pricing)
  - Rate limits are reported as 15 req/s and 500/min for Domain Search and Email Finder. — [Generect (third-party)](https://generect.com/blog/hunter-io-api/) via search
- **Lusha**:
  - Starter $49.9/month (400 credits); Pro $69.9 (600); Premium $399.9 (3,400).
  - A verified email costs 1 credit and a phone 5 credits (≈$0.62 per phone on Starter).
  - One credit pool covers "Workspace, extension, API and MCP". Page modified 2026-11-16.
  — [Lusha pricing](https://www.lusha.com/pricing/)
  - Sources disagree on the phone price (5 vs 10 credits); it reportedly fell from 10 to 5 in Feb–Apr 2026. — [Emelia](https://emelia.io/software/lusha/pricing) via search
- **Kaspr**:
  - Starter €45–59 per user per month with 100 phone credits; Business €79–99 with 200.
  - API access "only upon request" on Starter/Business, with limits listed as 20/hour and 250/day.
  - Phone add-ons cost €0.20–€0.35 each.
  — [Kaspr pricing](https://www.kaspr.io/pricing)
- **Dropcontact**:
  - Starter €79/month and Growth €120/month, with credit tiers from 500 to 150,000 per month; Enterprise from 200,000 credits/month.
  - "API & MCP access" on Starter, "Pay on success".
  - Company data enrichment, company-name-to-domain matching and company change detection are Growth features.
  — [Dropcontact pricing](https://www.dropcontact.com/pricing)
- **Findymail** and **Prospeo**, from competitor pages because their own pages could not be read:
  - Findymail: 1 credit per email, 10 per phone; API "requires an active subscription"; HTTP 402 when out of credits. — [LeadMagic blog (competitor)](https://leadmagic.io/blog/findymail-pricing) via search
  - Prospeo: 1 credit per verified email, 10 per mobile, 0 on a miss; plans about $39–$249/month. — [FullEnrich content (competitor)](https://fullenrich.com/content/prospeo-pricing) via search
- **HubSpot Breeze Intelligence (ex-Clearbit)**:
  - An undated HubSpot pricing guide lists 1 credit = 1 enriched company or contact, at $30/month for 100 ($0.30), $150 for 1,000 ($0.15) and $700 for 10,000 ($0.07), with no rollover. — [HubSpot Breeze Intelligence pricing guide (PDF)](https://www.hubspot.com/hubfs/Agency/GTM%20-%20Product%20Resources%20(Justin)/Product%20Folders%20(EN)/HubSpot%20AI/Breeze%20Intelligence%20-%20Pricing%20Guide.pdf) via search
  - HubSpot's current unified credits cost "$10/1,000 credits". The "Data agent" is listed at "10 credits / response", but no per-record enrichment cost is published there. — [HubSpot credits](https://www.hubspot.com/products/artificial-intelligence/credits)
  - Pay-as-you-go became the default for credits bought from 16 Sep 2026. — [HubSpot KB, updated 12 Nov 2026](https://knowledge.hubspot.com/account-management/understand-hubspot-credits-and-billing)
  - Breeze Intelligence is only usable inside HubSpot. — [LeadMagic API pricing page (competitor table)](https://leadmagic.io/pricing/api)
- **Clay**:
  - Pricing was overhauled on 11 March 2026 into Data Credits plus Actions. — [Clay legacy plans](https://university.clay.com/docs/legacy-plans) via search
  - Launch costs $185/month (2,500 credits, 15,000 actions) and Growth $495/month (6,000 credits, 40,000 actions). The HTTP API is listed on Growth.
  - "Each credit costs a few pennies", and one-off top-ups carry a 30% premium.
  — [Clay plans and billing](https://university.clay.com/docs/plans-and-billing)

**Terms on storing, displaying and reselling**
- **Apollo API terms (last updated 13 Aug 2024)**:
  - Licence "solely for your internal business purposes". Selling, sublicensing or distributing is barred.
  - You may not "integrate the APIs with your product or services, unless Apollo has authorized or approved such access or integration", nor use them to compete with Apollo.
  - Apollo may terminate "for any reason". The liability cap is $100.
  — [Apollo API terms](https://www.apollo.io/terms/api)
  - Apollo's help centre: powering a customer-facing product, sharing data with customers or reselling requires a separate agreement with custom pricing. — [Apollo KB](https://knowledge.apollo.io/hc/en-us/articles/20727684184589) via search snippet (page refused fetching)
- **Firecrawl's Apollo data schedule (effective 2026-10-07)**:
  - Allowed: "display, use, copy, cache, store, and make derivative works" for internal sales, marketing and recruiting.
  - Prohibited: making the data "available to anyone outside your organization", including through a product feature, an API, an export, or an AI agent's output. Also prohibited: training AI on it and building competing products.
  - After access ends you may keep data already delivered.
  - Opt-out and deletion requests must be honoured, and that obligation survives the end of access.
  — [Firecrawl Apollo terms](https://www.firecrawl.dev/terms/third-party-data/apollo/F-1.0.2)
- **PDL**: Firecrawl's copy of PDL's schedule lists resale, sublicensing and distribution of PDL data "or information derived from it" to third parties as prohibited. — [Firecrawl PDL terms](https://www.firecrawl.dev/terms/third-party-data/people-data-labs/I-1.1.0) via search snippet
- **OpenCorporates**: the self-serve API plans (Essentials, Starter, Basic) "allow internal and external use". — [OpenCorporates pricing](https://opencorporates.com/pricing/)
- **Claude web search**: "When displaying API outputs directly to end users, citations must be included to the original source." — [Claude web search tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)

### Inferences
- **Phase 1 (seller's own use)** fits most vendors' internal-use licences. Storing enriched records in Postgres for your own sales use is generally allowed: explicit in the Firecrawl/Apollo schedule, not addressed in Apollo's direct terms.
- **Phase 2 (a tenant feature)** needs one of three models:
  - (a) **Bring your own key**: each tenant connects its own FullEnrich, Dropcontact or other account, and the CRM orchestrates. This is the cleanest under these terms, and Clay and BetterContact Enterprise already work this way.
  - (b) A **reseller/OEM agreement** negotiated per vendor.
  - (c) **Sources whose terms allow external use** (OpenCorporates self-serve, official registries such as BORME), plus first-party LLM web research over public sites.
  Using the seller's own Apollo/PDL account to fill tenants' CRMs would breach the terms quoted above.
- Design for **async, non-idempotent, credit-metered vendor APIs**:
  - Store a vendor request id before calling, and never blindly retry a POST (BetterContact doubles the charge).
  - Treat 402 and 429 responses as states to handle.
  - Keep a per-tenant credit ledger.
- Price is rarely decisive at a founder-led volume. 1,000 companies × (1 company profile + 2 contacts × email) costs roughly $50–$150 with FullEnrich, LeadMagic or Dropcontact. Mobiles cost 5–10× more per hit.

### Gaps
- The current wording of Apollo's customer-facing-use help article could not be fetched (403). PDL's services subscription agreement and Acceptable Data Use Policy were not read.
- No per-record HubSpot credit cost for data enrichment under the 2026 unified credits.
- Findymail's and Prospeo's own pricing pages could not be read; their figures come from competitors.
- ZoomInfo GTM AI's terms on storage and reuse were not read. Cognism's API pricing was not found (sales-led).

---

## 3. Email verification and catch-all handling

### Takeaway
Bulk verification is cheap: about $0.002–$0.008 per address at volume (Bouncer, MillionVerifier), and up to about $0.02 per address on ZeroBounce's smallest pay-as-you-go pack. Several vendors do not charge for "unknown" results. Catch-all (accept-all) domains are the real problem. About a third of a 2026 European/US benchmark sample sat on catch-alls, and no independent accuracy figure for catch-all verification exists. Every tool scores these addresses rather than confirming them.

### Cited Findings
- **Bouncer** (one-time credits, never expire):

  | Pack | Price | Per email |
  |---|---|---|
  | 1,000 | $8 | $0.008 |
  | 10,000 | $60 | $0.006 |
  | 100,000 | $400 | $0.004 |
  | 1,000,000 | $2,000 | $0.002 |

  "Never charge for duplicated email addresses… nor for 'unknown' results." Footer: "Hosted in 🇪🇺". — [Bouncer pricing](https://www.usebouncer.com/pricing)
- **MillionVerifier**: 50,000 for $89 ($0.00178/credit) and 1M for $449. "Advanced catch-all verification at no extra cost", "Full refund on any risky email", and credits "never expire". — [MillionVerifier](https://www.millionverifier.com/)
- **ZeroBounce**:
  - Pay-as-you-go "starts at $39 USD for validating 2,000 email addresses" (~$0.02 each). The ZeroBounce ONE subscription costs $99/month, and the free tier gives 100 credits/month.
  - "We will never charge you for 'unknown' results". Scoring (AI risk score) costs 1 extra credit per address.
  — [ZeroBounce pricing](https://www.zerobounce.net/email-validation-pricing)
- **NeverBounce**: the pricing page refused fetching (403). A roundup puts it at $8 per 1,000, like Bouncer, and says it charges for unknowns. — [Search result roundups](https://hackceleration.com/labs/switch/neverbounce) (third-party, unverified)
- **LeadMagic validation**: 0.25 credit for a conclusive result, unknowns free. — [LeadMagic API pricing](https://leadmagic.io/pricing/api)
- **Hunter verification**: 0.5 credit per address. — [Hunter pricing](https://hunter.io/pricing)
- **Apollo email validation**: up to 1 credit "whatever the verdict". — [Apollo API pricing](https://docs.apollo.io/docs/api-pricing.md)
- **Catch-all prevalence:**
  - About one third (also stated as 36%) of Anymail's 5,000-contact US/UK/FR/DE sample sat on catch-all domains. — [Anymail Finder benchmark](https://anymailfinder.com/email-finder-benchmark)
  - Clearout, a vendor, claims 40–60% of B2B addresses sit on catch-all domains. — [Clearout](https://clearout.io/catch-all-email-verification/) via search
- **Why catch-alls are hard:** the server accepts mail to any address, so an SMTP check returns "valid" either way, and some bounce later. Tools "score these instead of guessing". — [Dev.to guide](https://dev.to/zackrag/catch-all-email-verification-in-b2b-prospecting-what-apollo-and-hunterio-dont-tell-you-59o7) via search
- **Prospeo** concedes that accuracy on accept-all domains is lower than its headline 98%. — search result summary citing Prospeo's own page (unverified)
- **Benchmark adjudication**: Anymail's benchmark let BounceBan alone adjudicate catch-alls, a sign that the specialist catch-all verifiers are treated as a separate class. — [Anymail Finder benchmark](https://anymailfinder.com/email-finder-benchmark)
- **Finders with catch-all handling built in:**
  - Dropcontact's Starter includes "advanced catch-all verification". — [Dropcontact pricing](https://www.dropcontact.com/pricing)
  - BetterContact charges catch-alls only when they verify `catch_all_safe` with its option on. — [BetterContact docs](https://doc.bettercontact.rocks/api-reference/credits.md)

### Inferences
- Verification is cheap enough to run **right before every sequence enrolment**, not only at enrichment time. At $0.002–$0.008 per address, re-verifying 1,000 contacts costs a few dollars. Pick a vendor that does not bill unknowns: Bouncer, ZeroBounce, or LeadMagic for validation.
- Store a verification status with a timestamp and the vendor, and a three-way `valid` / `catch_all_risky` / `invalid` state (unknown kept separate). Throttle sends to catch-all addresses rather than dropping them, since for SME manufacturers they may be a large share of reachable people.
- Bouncer's EU hosting is relevant if the CRM wants EU-only processors.

### Gaps
- No independent, send-based accuracy test of catch-all verifiers was found. The reported 2026 Instantly verification benchmark is vendor-published and was not read.
- NeverBounce's current price and Bouncer's catch-all feature (if any) were not confirmed.

---

## 4. LLM web-research enrichment (custom fields from company websites): tools, cost per company, hallucination control

### Takeaway
Filling custom fields such as "makes configured or engineered-to-order products?" or "which ERP?" from a company's own site now costs about **$0.005–$0.10 per company**. That holds whether it is built directly on Claude (web search at $10 per 1,000 searches plus tokens; web fetch at token cost only) or bought as a structured-research API (Parallel Task API $5–$100 per 1,000 runs for lite→pro; Exa Agent $0.012–$0.50 per request; Firecrawl scrape + JSON extraction about $0.005 per page; Tavily $0.005–$0.008 per credit). Clay's Claygent costs 1–3 data credits plus an action per row. Hallucination is measurable: 3–13% of citation URLs from LLMs and deep-research agents are fabricated. Checking every cited URL and quote mechanically brings that under 1% in experiments. Per-field citations, calibrated confidence and an explicit "unknown" answer are the standard controls.

### Cited Findings
**Claude's own tools**
- Web search costs "$10 USD per 1,000 searches, plus standard token costs". "Search results count as input tokens, both while Claude keeps searching within a turn and in later conversation turns". Failed searches are not billed. — [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- "The web fetch tool is available on the Claude API at no additional cost", so you pay tokens only. An average 10 kB page is about 2,500 tokens, and `max_content_tokens` caps it. — [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- Code execution is free when used together with `web_search_20260209`/`web_fetch_20260209` or later. That enables "dynamic filtering": Claude filters results in code before they reach context. — [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing); [web search tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)
- Token prices per million (input/output):

  | Model | Input | Output | Cache hits |
  |---|---|---|---|
  | Claude Haiku 5.5 (prompts ≤100k tokens) | $0.10 | $0.50 | |
  | Claude Sonnet 5.5 | $2 | $10 | $0.10 |
  | Claude Opus 5.5 | $4 | $20 | |

  US-only inference is a 1.1× multiplier. — [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- Web search controls:
  - "Citations are always enabled for web search", each with `url`, `title` and `cited_text` (up to 150 characters).
  - `max_uses`, `allowed_domains`/`blocked_domains` and `user_location` are available.
  - Web search is ZDR-eligible, but dynamic filtering is not.
  — [Claude web search tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)
- Web fetch can only fetch URLs that have already appeared in the conversation: user messages, client tool results, or earlier search/fetch results. It cannot fetch "URLs that appear only in its own output". Anthropic warns of data-exfiltration risk when untrusted input sits alongside sensitive data. — [Claude web fetch tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-fetch-tool)

**Parallel**
- Task API, per 1,000 runs: lite $5, base $10, core $25, core2x $50, pro $100, ultra $300 … ultra8x $2,400. "Only charged for successfully completed runs." — [Parallel pricing docs](https://docs.parallel.ai/getting-started/pricing)
- Search API $1–$5 per 1,000; Extract $1 per 1,000 URLs.
- FindAll (entity discovery) charges a fixed cost plus a per-match cost, e.g. core $2 + $0.15 per match. Enrichments add a per-match cost at the chosen processor's price. — [Parallel pricing docs](https://docs.parallel.ai/getting-started/pricing)
- The Task API takes an output schema and returns "Basis": "comprehensive citations linking to source materials" plus reasoning per field. "For most processors, we also provide confidence scores that are calibrated." — [Parallel Task API blog](https://parallel.ai/blog/parallel-task-api) (2025)
- The same blog charts lite/base/core at about 64/75/77% on its own WISER-Atomic test. This is a vendor benchmark, and the blog notes its processors are slower than competitors.

**Exa**
- Search $4–$7 per 1,000 requests; deep search $12–$15 per 1,000; contents $1 per 1,000 pages; Answer $5 per 1,000. — [Exa pricing](https://exa.ai/pricing)
- Agent, fixed effort per request: minimal $0.012, low $0.025, medium $0.10, high $0.50, xhigh $1.00. Agent contact enrichment costs $0.02 per email and $0.07 per phone. — [Exa pricing](https://exa.ai/pricing)
- Websets cost "$0.10 per Agent Compute Unit (ACU) plus $5 per 1,000 searches".
- An Enterprise plan is $12,000/yr with Zero Data Retention. The free tier is $10/month.
  — [Exa pricing](https://exa.ai/pricing); [Websets FAQ](https://exa.ai/docs/websets/faq)
- Websets "finds candidates and checks each one against your criteria. Only matching results become items". Each criterion should be verifiable from public web pages, and `count` is "a target, not a guarantee". The FAQ does not describe per-criterion citations. — [Exa Websets FAQ](https://exa.ai/docs/websets/faq)

**Firecrawl**
- Scrape costs 1 credit per page, and JSON (LLM) extraction "+4 credits per page" (5 in total). Search costs 2 credits per 10 results; map 1 credit per call. — [Firecrawl billing docs](https://docs.firecrawl.dev/billing.md)
- Plans: Free 1,000, Hobby 5,000, Standard 100,000, Growth 500,000 and Scale 1,000,000 credits per month. — [Firecrawl billing docs](https://docs.firecrawl.dev/billing.md)
- Hobby is $19/month for 5k and Standard $99/month for 100k (≈$0.001/credit). — [Apidog](https://apidog.com/blog/firecrawl-alexandria-pricing/)

**Tavily**
- 1,000 free credits/month; pay-as-you-go $0.008/credit; plans from $30 for 4,000 to $500 for 100,000 ($0.005). — [Tavily credits docs](https://docs.tavily.com/documentation/api-credits.md)
- Search costs 1 credit (basic) or 2 (advanced); extract 1 credit per 5 URLs; crawl ≈3–5 credits per 10 pages; research 4–250 credits.

**Clay's Claygent**
- Web research costs, in data credits per row: Clay "Helium" 1, "Argon" 3, GPT-5 Mini 1, Gemini 2.5 Flash 1. Frontier models are "variable" at "0% markup", with a P75 estimate withheld up front. — [Clay AI pricing](https://university.clay.com/docs/ai-pricing)
- Every AI prompt also costs 1 action. Bring-your-own-key is allowed. — [Clay AI pricing](https://university.clay.com/docs/ai-pricing); [Clay plans](https://university.clay.com/docs/plans-and-billing)

**Hallucination evidence**
- Rao, Wong and Callison-Burch (arXiv 2604.03173, 3 Apr 2026) tested 10 models and agents (DRBench, 53,090 URLs) and 3 models (ExpertQA, 168,021 URLs). — [arXiv](https://arxiv.org/abs/2604.03173)
  - "3–13% of citation URLs are hallucinated"; 5–18% don't resolve.
  - Deep-research agents produce more citations but hallucinate URLs at higher rates.
  - With a URL-checking tool (urlhealth), agentic self-correction cut non-resolving URLs "6–79×" to "under 1%", depending on the model's tool-use competence.

### Inferences
- **Worked cost estimate for one company on Claude** (assumptions: about 3 searches, 4–5 fetched pages ≈ 12k tokens, about 10k tokens of search results, about 1k output tokens):

  | Model | Searches | Tokens | Total |
  |---|---|---|---|
  | Sonnet 5.5 | $0.03 | ~$0.05 input + $0.01 output | ≈ $0.08–$0.10 |
  | Haiku 5.5 | $0.03 | ~$0.003 | ≈ $0.035 |

  On Haiku, search fees dominate. Skipping search, by fetching the known domain's home, about and products pages directly, cuts the cost to tokens only (under a cent on Haiku). Fixed-price alternatives cost $0.01–$0.10 per company: Parallel core at $0.025 per run, Exa Agent low at $0.025, Firecrawl 5 pages + JSON at about $0.025.
- For SME manufacturers, **domain-scoped fetching beats open search**. The company's own site (product pages, "about", careers pages mentioning "SAP Business One", case studies) is the evidence. `allowed_domains` restricts search, and fetch takes only URLs that are in context. ERP use is often only discoverable from job ads, partner case studies or the ERP partner's own reference pages, so allow one or two open searches for that field.
- **Hallucination controls that fit a Postgres CRM:**
  - (1) Enum or boolean output schema with an explicit `unknown`.
  - (2) A required evidence object per field: URL plus quoted text.
  - (3) Server-side check that the URL was actually fetched in this run and that the quote appears in the fetched text. This is a string match, the cheap analogue of urlhealth.
  - (4) Model-reported confidence. Parallel's calibrated confidence is a vendor claim.
  - (5) Low-confidence or high-value fields go to a human review queue.
  - (6) Store evidence and timestamps per field so they can be re-checked on refresh.
- Citations shown to end users must link to the source (Anthropic's display requirement). That fits a "show evidence" UI anyway.
- Licensing: fields derived by your own LLM reading public company websites carry no vendor resale clause, unlike Apollo or PDL data. That makes them the most portable enrichment for the later tenant feature, subject to each site's terms and robots rules (not researched).

### Gaps
- No independent benchmark of LLM agents on firmographic/technographic field extraction (e.g. ERP detection accuracy) was found.
- Exa's per-ACU cost per typical Webset item and Clay's exact dollar value per data credit ("a few pennies") are not published.
- Robots.txt and website-terms implications of automated fetching for enrichment were not researched.
- Other 2026 arXiv papers on citation verification (CiteAudit; deep-research citation evaluation) were seen only in search snippets and are not cited here.

---

## 5. Spanish company data (BORME, eInforma, Axesor, Informa D&B, SABI/Orbis, Iberinform, CNAE) and EU-wide sources

### Takeaway
Spain has a **free official daily feed**: the BORME open-data API, which publishes registry acts such as incorporations, appointments, dissolutions and insolvencies, but no CNAE, headcount or web/contact data. For firmographics, the realistic programmatic sources are:
- **eInforma's API**, from €40/month for 100 company records. Fields include CNAE, employees, sales, website, phone, corporate email and main officer.
- **Informa D&B's API Empresas**: the API is free and the data is billed under a contract, with a change-monitoring service.

SABI (Moody's/BvD with Informa) and Axesor are quote-only. OpenCorporates sells API access from £2,250/yr, allowing external use. CNAE-2025 (in force 16 Jan 2025) is replacing CNAE-2009, so sources may carry either code set.

### Cited Findings
**BORME (official registry gazette)**
- The API is `GET https://boe.es/datosabiertos/api/borme/sumario/{AAAAMMDD}`, returning XML or JSON (Accept header). The summary links each item's PDF, and HTML/XML for some sections. — [BOE BORME API doc (PDF)](https://www.boe.es/datosabiertos/documentos/APIsumarioBORME.pdf) via search
- Coverage and content (BOE FAQ):
  - Summaries exist "Desde enero de 2009", published every working day.
  - Section 1 "Empresarios" (registered acts, by province).
  - Section 2 (legal notices: balance sheets, meetings, mergers, insolvency, dissolutions, capital changes).
  - The signed PDF is the only official version. Reuse is subject to the BOE reuse conditions.
  — [BOE BORME FAQ](https://boe.es/datosabiertos/faq/borme.php?lang=en)
- **Third-party BORME tools:**
  - LibreBORME: free software (AGPL v3) with an API, tracking new companies, partners, resignations and insolvency. — [datos.gob.es: LibreBORME](https://datos.gob.es/en/aplicaciones/libreborm)
  - OpenMercantil: structures BORME data with a documented API, and says it is not an official source. — [datos.gob.es: OpenMercantil](https://datos.gob.es/es/aplicaciones/openmercantil)

**eInforma**
- API plans: Clásico 100, Plata 250 and Oro 500 company records/month, "Desde solo 40€ al mes" excl. VAT, with 2 free months on a 12-month contract. Contracts auto-renew unless notice is given 15 days ahead. — [eInforma API contratación](https://www.einforma.com/modos-contratacion-api)
- Default fields: name, trade name, address, legal form, **CNAE**, last balance filed, CIF, status, **phone**, fax, **website**, **corporate email**, **main officer**, share capital, **sales** with year, **employees**, incorporation date. — [eInforma API contratación](https://www.einforma.com/modos-contratacion-api)
- A Marketing API for company lists runs "Desde 48 € al mes" for 1,000 queries. — [eInforma API](https://www.einforma.com/api/empresas) via search
- Without the API, web lookups are capped daily (5,000 records predictive, 1,500 by search). — [eInforma API conditions](https://www.einforma.com/api/condiciones-generales-api) via search

**Informa D&B**
- API Empresas: "The API service is free of charge, we will only charge the cost of the data", in JSON, with a monitoring ("vigilancia") service on daily database changes. Informa claims the largest company database in Spain, fed by BORME and BOE among other sources. — [Informa API](https://www.informa.es/informacion-empresarial/api) via search; [Informa API catalogue](https://www.informa.es/necesidades/api-empresas/catalogo-api)
- D&B Direct+ covers international companies (600–650M cited). — [Informa internacional](https://www.informa.es/informacion-empresarial/internacional) via search
- No prices are published. — [Informa API catalogue](https://www.informa.es/necesidades/api-empresas/catalogo-api)

**SABI, Axesor, OpenCorporates**
- SABI (Moody's, ex-Bureau van Dijk, developed with Informa) covers about 2.9M Spanish and 900k Portuguese companies. — [IQS library guide](https://biblioteca.iqs.edu/en/?p=11511) via search
- Informa has exclusive commercialisation of the new SABI version. No public price was found. — [Informa press release](https://www.informa.es/notas-de-prensa/informa-d-and-b-y-moodys-cierran-un-acuerdo-para-el-suministro-de-informacion-empresarial) via search
- Axesor sells company, financial, risk and delinquency data, plus an "API Qualitas"; marketing databases are priced per record. No public API price. — [Axesor marketing DBs](https://www.axesor.es/bases-datos-marketing/empresas); [datos.gob.es: Axesor](https://datos.gob.es/es/empresas/axesor) via search
- OpenCorporates API plans (all allowing "internal and external use"); Enterprise adds bulk data and jurisdiction choice. — [OpenCorporates pricing](https://opencorporates.com/pricing/)

  | Plan | Price | Calls per month | Calls per day |
  |---|---|---|---|
  | Essentials | £2,250/yr | up to 500 | 200 |
  | Starter | £6,600/yr | up to 2,500 | 500 |
  | Basic | £12,000/yr | up to 5,000 | 1,000 |

**CNAE-2025**
- Approved by Real Decreto 10/2025 (BOE 15 Jan 2025). It adapts NACE Rev. 2.1. — [BOE-A-2025-587](https://boe.es/boe/dias/2025/01/15/pdfs/BOE-A-2025-587.pdf)
- INE statistics publish on CNAE-2025 from 2026, phased in until 2031. — [INE explanatory document](https://www.ine.es/daco/daco42/clasificaciones/cnae25/documento_explicativo_CNAE_2025.pdf) via search
- A commercial source says Section C (manufacturing) has 24 divisions starting at 10. — search result (unverified commercial source)

### Inferences
- A cheap Spain-first company layer:
  - (1) Seed and refresh from BORME daily summaries (free). Use them for new incorporations, officer appointments and departures (useful job-change or new-decision-maker triggers) and insolvency or dissolution (disqualifiers).
  - (2) Pull firmographics (CNAE, employees, sales, website, generic phone/email, main officer) per target from eInforma or Informa.
  - (3) Use LLM web research for what no registry has (configured products, ERP).
  eInforma's 100-records-per-month entry plan is small. Building a target list of thousands of manufacturers would need its Marketing API, a custom quote, or SABI.
- BORME text is semi-structured (per-province PDFs, XML for some sections). Parsing officer appointments reliably needs a parser, or a third-party structured feed (LibreBORME, OpenMercantil). Personal names of officers in BORME are personal data under GDPR, even though the publication is official.
- Map both CNAE-2009 and CNAE-2025 codes. Likely-relevant manufacturing divisions for configured or engineered-to-order products are 25 (fabricated metal), 27 (electrical equipment), 28 (machinery), 29–30 (vehicles and transport equipment), 31 (furniture), 22 (plastics) and 16 (wood). This list comes from standard NACE division titles and should be validated against the BOE annex.
- For the EU phase, OpenCorporates' external-use licence makes it a candidate for a tenant-facing company lookup. Its call caps (500–5,000/month) are low.

### Gaps
- Iberinform (Crédito y Caución group) was not researched.
- Orbis and SABI pricing: not found (quote-only). Axesor and Informa price lists: not public.
- Registradores de España (annual accounts, nota simple) API and prices were not researched (search budget exhausted).
- EU-wide registry access was not researched. Leads to verify:
  - The EU High-Value Datasets implementing regulation, which requires free API access to basic company-register data.
  - BRIS, the EU business registers interconnection.
  - National APIs such as France's Sirene and the UK's Companies House, often free.
- The exact BOE reuse licence text, including any limits on reusing personal data from BORME, was not read.

---

## 6. Data decay, re-enrichment cadence, deduplication and identity resolution

### Takeaway
B2B contact data decays at roughly 2% a month (about 22–30% a year for emails). Much higher annual rates are quoted for "any change" (≈70%), job title (≈66%) and phone (≈43%). Most of these figures trace back to vendor or aggregator pages, and the popular 22.5% is a simulation, not a measurement. The practical cadence is to verify emails before every send, re-enrich people on events (bounce, job change, BORME appointment or departure), and refresh companies periodically. For identity resolution, company→domain matching is the step most likely to go wrong, with wrong-domain errors of 1–22% across tools in the send-based benchmark. So the company domain must be resolved and stored as the key before any person enrichment.

### Cited Findings
**Decay rates**
- Aggregated decay statistics (Landbase, Jan 2026, an aggregator that does not label which figures are measured):
  - 22.5%–70.3% per year.
  - 2.1% per month ≈ 22.5% per year (SMARTe; this traces to HubSpot's MarketingSherpa-based simulation).
  - ZeroBounce: email decay 28% per year.
  - RevenueBase: 3.6% email decay in November 2024 alone.
  - IndustrySelect (study of 1,000 contacts, undated): 37.3% change email within 12 months, 42.9% phone, 65.8% title or function, 70.8% at least one change.
  — [Landbase decay statistics](https://www.landbase.com/blog/data-decay-rate-statistics)
- The 22.5% figure traces to a HubSpot "Database Decay Simulation" based on MarketingSherpa research, i.e. a simulation. — [Search result summary of Landbase/Apollo/Saleshandy pages](https://www.landbase.com/blog/data-decay-rate-statistics)
- Cognism claims "30-day data refresh rates" for its database. — [Cognism EMEA](https://www.cognism.com/emea-b2b-data)

**Refresh and repeat-charging rules**
- ZoomInfo's "Records Under Management" (Enterprise): an enriched record is not re-charged for 12 months. — [gtm.ai pricing](https://gtm.ai/pricing)
- Hunter: repeat searches or verifications in a billing period count once. — [Hunter pricing](https://hunter.io/pricing)
- Dropcontact's Growth plan includes "company change detection" and "company name to domain matching"; Enterprise adds "real-time enrichment notifications". — [Dropcontact pricing](https://www.dropcontact.com/pricing)
- Informa's API offers a monitoring service with alerts on changes to companies in your portfolio. — [Informa API catalogue](https://www.informa.es/necesidades/api-empresas/catalogo-api)

**Identity resolution and matching**
- Wrong company domain was a large share of error in Dropcontact's send-based test: Dropcontact 1.0%, Findymail 5.2%, FullEnrich 11.7%, Aeroleads 14.7%, GetEmail 22.5%. The test checked company-to-domain matching by manual dual entry. — [Dropcontact benchmark](https://www.dropcontact.com/email-finder-benchmark)
- FullEnrich offers reverse email lookup (1 credit) and a person + company profile (0.25 credit, free with enrichment). — [FullEnrich pricing](https://fullenrich.com/pricing.md)
- Apollo charges 1 credit for company enrichment, with bulk endpoints taking up to 10 records per request. — [Apollo API pricing](https://docs.apollo.io/docs/api-pricing.md)

### Inferences
- **Cadence for a high-ticket, low-volume pipeline:**
  - Verify each email at enrolment time (cheap, see §3).
  - Re-enrich a person on a bounce, a reply saying "no longer here", or a BORME officer departure.
  - Re-run the full person enrichment for active-pipeline contacts about quarterly (≈6% decay per quarter at 2%/month).
  - Refresh company firmographics yearly, or when BORME or Informa's monitoring reports an act.
  - Re-run LLM-derived custom fields (ERP, product type) yearly or on a website change.
  - Record `enriched_at` / `verified_at` and the vendor per field, so staleness is a query, not a guess.
- **Keys:**
  - Company: the registrable domain, normalized (lowercase, no "www", punycode, the eTLD+1 from the public suffix list), with the Spanish CIF/NIF as a second strong key when a registry source supplies it.
  - Person: a normalized LinkedIn URL when known, otherwise (normalized name + company domain), with work email as a strong but decaying key.
  - Multi-domain groups (brand sites vs legal entity) need an alias table rather than one domain column.
- **Dedup order:** exact key match (CIF, domain, email) → normalized fuzzy name match within the same domain → human merge queue. Never auto-merge across domains. Postgres unique indexes on normalized domain and email per tenant enforce the exact layer.
- **Resolve and store the company domain first, then ask finders for the person** (inputs: name + domain, not name + company name). This removes the wrong-domain error class that dominated the waterfall tools' errors in the send-based test.

### Gaps
- No primary, methodologically transparent 2025–2026 decay study was retrieved. Lusha's reported measurement of about 1% a month, mentioned in search snippets, could not be located (search budget exhausted). IndustrySelect's study is undated.
- No decay figures specific to Spain or the EU, or to manufacturing.
- No authoritative source on B2B identity-resolution practice (e.g. vendor match-rate methodology) was retrieved. The keys and dedup recommendations above are design inferences, not sourced findings.
