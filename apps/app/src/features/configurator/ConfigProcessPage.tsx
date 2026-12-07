import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  IllustratedMessage, Input, Label,
  Link, ObjectPage, ObjectPageSection, ObjectPageTitle, Popover, ResponsivePopover, Text, Title,
  ToggleButton, Toolbar,
  ToolbarButton, ToolbarItem,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/NoData.js";
import { historyKey, itemsTableOf, type Val } from "@confire/config-engine";
import { orpc, useCurrency } from "../../orpc.ts";
import { lifecycleOf, stepInfo } from "@confire/db/lifecycle";
import { toast } from "@confire/ui/feedback/toast.ts";
import { configuratorSections } from "@confire/ui/configurator/ConfiguratorForm.tsx";
import { GENERAL_SECTION } from "@confire/ui/configurator/formHelpers.ts";
import { GridForm } from "@confire/ui/list-report/Grid.tsx";
import { useI18n } from "../../i18n.ts";
import { PriceAnalysis } from "./PriceAnalysis.tsx";
import { CostRail } from "./CostRail.tsx";
import { SimilarConfigs } from "./SimilarConfigs.tsx";
import { configMessages } from "./configMessages.ts";
import { GeneralForm } from "./GeneralForm.tsx";
import { ProcessFooter } from "./ProcessFooter.tsx";
import { useConfigProcess } from "./useConfigProcess.ts";
import { quotationName } from "../docs/quotations/name.ts";
import { PageMessages, useRefusals } from "@confire/ui/feedback/PageMessages.tsx";
import { PageBreadcrumbs } from "@confire/ui/shell/PageBreadcrumbs.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useAssistantShell } from "../assistant/shell.ts";
import { fieldMarks, sourceTip, type Sources } from "../assistant/marks.ts";
import type { Source } from "../assistant/cards/registry.tsx";

// The General fields the configurator waits for: the form shows once none is missing.
const GENERAL = new Set(["name_required", "batches_required"]);

// A configured block of a quotation (quotations spec §5.2): one scrolling page — General, the model's sections,
// Candidates and Similar configurations — with the cost rail beside every section. The server computes
// everything on the page (configs.get's view); this draws it, sends what the user changed, and waits for the
// answer. Its quotation's step decides whether it is edited (configs.get's canEdit): only a draft is. Done goes
// back to the quotation, whose lines are this block's.
export function ConfigProcessPage({ id }: { id: string }) {
  const i18n = useI18n();
  // getText reads `this`; a bare pass into the pure helpers would lose it.
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const navigate = useNavigate({ from: "/$slug" });
  const currency = useCurrency();
  // The ObjectPage's root: the scroller the rail sticks in, and what a section jump scrolls.
  const [page, setPage] = useState<HTMLElement | null>(null);
  const proc = useConfigProcess(id);
  const { q, view, project, form, selection, queue } = proc;
  // The quotation the block is of (the view's, never the URL's): the trail's name, and the step that says why a
  // block is read-only. A draft's read is Postgres.
  const quotationId = view?.project.quotationId ?? "";
  const quotation = useQuery({ ...orpc.quotations.get.queryOptions({ input: { id: quotationId } }), enabled: !!quotationId }).data;
  const toQuotation = () => void navigate({ to: "/$slug/quotations/drafts/$id", params: { id: quotationId } });
  // What opens the messages by itself: an edit the server refused, a calculation that failed. Never an edit on
  // its way, never a warning.
  const refused = useRefusals(
    queue.error?.refused ? queue.error : null,
    view?.canEdit && view.calculation.state === "failed" ? `calc:${view.calculation.message ?? ""}` : null,
  );

  // The batch quantity the items grid and the rail are priced at. Read through `batches` below, so
  // a deleted quantity falls back to the first rather than pricing at one that no longer exists.
  const [viewQty, setViewQty] = useState<number | null>(null);
  const [railOpen, setRailOpen] = useState(true);
  // Whether the footer is mounted. It outlives `showFooter` by its out animation, which is what
  // clears this; `showFooter` turning true sets it straight away (below).
  const [footerUp, setFooterUp] = useState(false);

  const model = view?.model;
  const batches = project?.batches ?? [];
  const tables = project?.tables ?? {};
  const entries = project?.entries ?? {};
  // The server's lock (assertWritable fences every write): only a draft's blocks are edited. The page goes
  // read-only rather than letting every edit walk into that error.
  const locked = !!view && !view.canEdit;
  // A portal quotation's model was the customer's pick (the server refuses a switch).
  const clients = !!quotation?.fromPortal;
  const cur = quotation?.step ? stepInfo(lifecycleOf({ beas: true }), quotation.step) : null;
  // Anything a model switch would throw away, the pending edit included, so the field locks on the
  // first change rather than when its answer lands.
  const modelLocked = Object.keys(entries).length > 0 || Object.values(tables).some((rows) => rows.length > 0) || queue.busy;
  // Only the Model select reads the list; once it is read-only, the payload's own model names itself.
  const models = useQuery({
    ...orpc.configs.models.queryOptions(),
    enabled: !modelLocked && !!project && !locked && !clients,
  });
  // The assistant (spec §4.1): the page tells the panel when an edit is still on its way, and draws
  // which values the assistant wrote and which wait on a question in the panel.
  const assistant = useAssistantShell();
  const { setDirty } = assistant;
  useEffect(() => { setDirty(queue.busy); return () => setDirty(false); }, [queue.busy, setDirty]);
  const [markOpen, setMarkOpen] = useState<{ key: string; opener: HTMLElement } | null>(null);
  const [noticeOpener, setNoticeOpener] = useState<HTMLElement | null>(null);
  // A typed margin the server would refuse: shown on the field, never sent.
  const [marginBad, setMarginBad] = useState(false);

  if (q.isPending) return <ObjectPageSkeleton />;
  if (q.error) return <PageError error={q.error} />;
  if (!view || !project || !model || !form) return null;

  const name = project.name.trim() || t("CONFIG_NEW");
  const general = (
    <GeneralForm locked={locked} clients={clients} head={project} batches={batches}
      modelName={model.name} models={models.data ?? []}
      saving={proc.update.isPending} modelLocked={modelLocked}
      onSave={(patch) => proc.commit(patch)} onModel={(modelId) => proc.update.mutate({ id, modelId })}
      onBatches={(next) => proc.commit({ batches: next })} />
  );

  const sources = (view.project.sources ?? {}) as Sources;
  const marks = fieldMarks(entries as Record<string, unknown>, sources, assistant.questionKeys[id] ?? [], (s) => sourceTip(s, (k, ...a) => t(k, ...a.map(String))), tables);
  const anyRead = Object.values(marks).some((m) => m.kind === "assistant");
  const pressMark = (key: string, opener: HTMLElement) => {
    if (marks[key]?.kind === "question") { if (!assistant.open) assistant.toggle(); return; }
    setMarkOpen({ key, opener });
  };
  const marked = markOpen ? sources[markOpen.key] : undefined;
  const markSource = marked?.source as Source | undefined;

  const candidates = view.candidates;
  // The configurator waits for General: the server lists what it still needs.
  const headReady = !view.missing.some((m) => GENERAL.has(m.code));
  // Nothing missing that a picked candidate does not fill, and not locked. The quote itself waits for
  // a current calculation and a pick (below).
  const ready = !locked && view.blocking.length === 0;
  // The items grid and the rail price one batch quantity at a time — every quantity is in the view.
  const itemsDef = itemsTableOf(model.definition);
  const itemQty = batches.find((b) => b === viewQty) ?? batches[0];
  const cost = view.costs.find((c) => c.batchQty === itemQty) ?? view.costs[0];
  const itemRows: Record<string, Val>[] = itemsDef ? form.tables[itemsDef.key] ?? [] : [];
  // What the candidates are priced at: the typed one while it is on its way, else the view's.
  const margin = queue.pending?.margin ?? view.margin;

  // Which row to quote is chosen in the Candidates section. A single candidate leaves nothing to
  // pick: the server quotes every batch quantity of it (effectiveSelection). The bar stays down
  // until that quote can actually be created — messages already say why it can't — then slides in.
  // An edit in flight does not drop it: the button waits, the bar does not bounce.
  const needsPick = candidates.rows.length > 1 && !view.selection.picks.length;
  const showFooter = ready && view.calculation.state === "current" && candidates.rows.length > 0 && !needsPick && !queue.error;
  if (showFooter && !footerUp) setFooterUp(true);
  // Focus first: focus entering the content is what sets the ObjectPage's scroll padding (the sticky
  // title and anchor bar), so the section lands below them rather than under.
  const goSection = (section: string) => {
    const el = page?.querySelector<HTMLElement>(`[id="ObjectPageSection-${section}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "start" });
  };

  // Fills only empty params, never a read-only one, and an items-grid column (`<table>.<column>`)
  // in the grid row the past row matched (the first, or a new one, when none did); the server takes
  // it from there. Nothing to fill is not an edit.
  const copyValues = (values: Record<string, Val>, item: number | null) => {
    const empty = (v: unknown) => v === undefined || v === null || v === "";
    const set: Record<string, Val> = {};
    const rows = itemsDef ? tables[itemsDef.key] ?? [] : [];
    // A row deleted since the answer came back: the first, as before there was an index.
    const at = item !== null && item < rows.length ? item : 0;
    const row = { ...rows[at] };
    let cells = 0;
    for (const m of model.definition.history?.mappings ?? []) {
      const v = values[historyKey(m)];
      if (v === null || v === undefined) continue;
      if (m.table) {
        if (m.table === itemsDef?.key && empty(row[m.param])) { row[m.param] = v; cells++; }
      } else if (empty(entries[m.param]) && model.definition.parameters.some((p) => p.key === m.param && !p.readonly)) set[m.param] = v;
    }
    const n = Object.keys(set).length + cells;
    if (n) proc.commit({ set, ...(cells ? { tables: { [itemsDef!.key]: rows.length ? rows.with(at, row) : [row] } } : {}) });
    toast(n === 0 ? t("CONFIG_TOAST_FILLED_NONE") : n === 1 ? t("CONFIG_TOAST_FILLED_ONE") : t("CONFIG_TOAST_FILLED_MANY", String(n)));
  };

  // A read-only configuration has nothing to configure, so the rail starts collapsed and stays that way.
  const railShown = railOpen && !locked;

  // No ObjectPageHeader and no message strips: everything the page has to say is one list behind
  // the title's MessageViewButton, grouped by the section it belongs to.
  const messages = configMessages({
    t, model: model.definition,
    missing: view.missing, issues: view.issues, form, calculation: view.calculation,
    writeError: queue.error,
    configErrors: [proc.update.error] as (Error | null)[],
    locked: locked && cur ? { step: cur } : false,
  });

  // The model's margin until this configuration sets its own. An engine input like the batches: a
  // change recalculates every candidate. Drawn in line with the candidates' parameter filters.
  const marginField = (
    <div style={{ display: "flex", flexDirection: "column", width: "14rem" }}>
      <Label for="cfg-margin" showColon>{t("CONFIG_MARGIN_PCT")}</Label>
      {/* Not a StepInput: with a decimal precision it flags a whole number as invalid. */}
      <Input id="cfg-margin" type="Number" value={String(margin)} readonly={locked}
        valueState={marginBad ? "Negative" : "None"} valueStateMessage={<div>{t("CONFIG_MARGIN_RANGE")}</div>}
        onInput={(e) => { const v = e.target.value; setMarginBad(v === "" || !(Number(v) >= 0 && Number(v) < 100)); }}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (e.target.value !== "" && v >= 0 && v < 100 && v !== margin) proc.commit({ margin: v });
        }} />
    </div>
  );

  const rail = railShown
    ? <CostRail page={page} cost={cost} rows={itemRows} cur={currency} busy={queue.busy} footerUp={footerUp} />
    : null;

  // Read-only has no edit to lose, so a locked page shows its configuration regardless.
  const configurable = headReady || locked;
  const generalSection = (
    <ObjectPageSection key={GENERAL_SECTION} id={GENERAL_SECTION} titleText={t("CONFIG_GENERAL")}>
      <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
        {/* The local AI notice, interactive (Fiori: a quotation is high-stakes): once, while
            any value the assistant read is still on the page. */}
        {anyRead ? (
          <Link design="Subtle" accessibilityAttributes={{ hasPopup: "dialog" }}
            onClick={(e) => setNoticeOpener(e.currentTarget as HTMLElement)}>{t("ASSISTANT_NOTICE")}</Link>
        ) : null}
        {general}
        {configurable ? null : (
          <IllustratedMessage name="NoData" design="Small" titleText={t("CONFIG_COMPLETE_GENERAL")}
            subtitleText={t("CONFIG_COMPLETE_GENERAL_SUB")} />
        )}
      </div>
    </ObjectPageSection>
  );

  const footer = (
    <ProcessFooter shown={showFooter} onGone={() => setFooterUp(false)}
      done={{ text: t("QUOTATION_TO_QUOTATION"), pending: queue.busy, onClick: toQuotation }} />
  );

  return (
    <>
    <ObjectPage
      hidePinButton
      ref={setPage}
      titleArea={
        <ObjectPageTitle
          breadcrumbs={<PageBreadcrumbs current={name} items={[
            { text: t("NAV_QUOTATIONS"), to: "/quotations" },
            { text: quotation ? quotationName(t, { DocNum: quotation.docNum, DocDate: quotation.header.DocDate }) : "…", to: `/quotations/drafts/${quotationId}` },
          ]} />}
          header={<Title>{name}</Title>}
          subHeader={model.name ? <Text>{model.name}</Text> : undefined}
          actionsBar={
            <Toolbar design="Transparent">
              {/* A Toolbar only measures — and overflows — its own item types: the plain
                  controls are wrapped, everything else is a ToolbarButton. */}
              <ToolbarItem overflowPriority="NeverOverflow">
                <PageMessages messages={messages} okText={t("CONFIG_OK")} openOn={refused}
                  onSection={goSection} />
              </ToolbarItem>
              {/* An edit that never reached the server is kept; this sends it again. */}
              {queue.error && !queue.error.refused ? (
                <ToolbarButton icon="refresh" design="Transparent" text={t("CONFIG_RETRY")} onClick={queue.retry} />
              ) : null}
              {/* A toggle, so the pressed state is announced — Fiori's trigger for side content. */}
              <ToolbarItem overflowPriority="NeverOverflow">
                <ToggleButton design="Transparent" disabled={locked} pressed={railShown}
                  icon={railShown ? "close-command-field" : "open-command-field"}
                  tooltip={locked ? t("CONFIG_READONLY_RAIL")
                    : railShown ? t("CONFIG_HIDE_INSIGHTS") : t("CONFIG_SHOW_INSIGHTS")}
                  onClick={() => setRailOpen((o) => !o)} />
              </ToolbarItem>
            </Toolbar>
          }>
        </ObjectPageTitle>
      }
      footerArea={footerUp ? footer : undefined}
    >
      {/* One flat array: ObjectPage reads sections (or booleans) off its children, one level deep. */}
      {[
        generalSection,
        ...(configurable ? configuratorSections({
          model: model.definition, form, tables: view.tables,
          marks, onMarkPress: pressMark,
          rows: tables, readOnly: locked, querySource: { modelId: project.modelId }, formulaOverride: true,
          onChange: (key, v) => proc.commit(v === undefined ? { unset: [key] } : { set: { [key]: v } }),
          onRowsChange: (key, rows) => proc.commit({ tables: { [key]: rows } }),
          itemMoney: cost && itemQty !== undefined ? { batchQty: cost.batchQty, rows: cost.items } : null,
          batches, itemBatch: itemQty, onItemBatchChange: setViewQty,
        }) : []),
        // The count rides in the anchor, like the model builder's issue counts — the Fiori
        // anchor-bar counter.
        <ObjectPageSection key="candidates" id="candidates" titleText={candidates.rows.length ? t("CONFIG_CANDIDATES_COUNT", String(candidates.rows.length)) : t("CONFIG_SECTION_CANDIDATES")}>
          {/* One Form like General and the model's sections: the analysis a full-width table item. */}
          <GridForm name={t("CONFIG_SECTION_CANDIDATES")}>
            {/* The prices are the calculation's own, so they render with the agent off. A pending edit
                is about to replace these candidates, so they stop taking picks. */}
            {candidates.rows.length > 0 ? (
              <PriceAnalysis model={model.definition} candidates={candidates} selection={selection} lead={marginField}
                onSelect={proc.pick} disabled={locked || queue.editing} loading={queue.editing && queue.sending} />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", inlineSize: "100%" }}>
                {marginField}
                <IllustratedMessage name="NoData" design="Medium" titleText={t("CONFIG_NO_CANDIDATES")}
                  subtitleText={t("CONFIG_NO_CANDIDATES_SUB")} />
              </div>
            )}
          </GridForm>
        </ObjectPageSection>,
        // No mappings means the History tab was never filled in — an empty "not set up" section is
        // just noise. Copy is an edit, so it waits for General and is gone once the page is locked.
        headReady && !locked && !!model.definition.history?.mappings.length && (
          <ObjectPageSection key="similar" id="similar" titleText={t("CONFIG_SIMILAR")}>
            <SimilarConfigs configId={id} model={model.definition} entries={entries} tables={tables} onCopy={copyValues} />
          </ObjectPageSection>
        ),
      ]}
    </ObjectPage>
    {rail}
    {/* Both popovers mount only while open: closed, they stayed in the page for nothing. */}
    {markOpen && markSource ? <ResponsivePopover open opener={markOpen.opener} headerText={t("ASSISTANT_MARK_TITLE")}
      onClose={() => setMarkOpen(null)}>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "22rem" }}>
          <Text style={{ color: "var(--sapContent_LabelColor)" }}>
            {"chat" in markSource ? t("ASSISTANT_MARK_CHAT")
              : markSource.page === null ? markSource.file : t("ASSISTANT_MARK_PAGE", markSource.file, String(markSource.page))}
          </Text>
          <Text style={{ fontStyle: "italic" }}>“{"chat" in markSource ? markSource.chat : markSource.quote}”</Text>
          {"quote" in markSource && String(marked!.value) !== markSource.quote.trim()
            ? <Text>{t("ASSISTANT_MARK_READ", Array.isArray(marked!.value) ? marked!.value.join(", ") : String(marked!.value))}</Text> : null}
        </div>
    </ResponsivePopover> : null}
    {noticeOpener ? <Popover open opener={noticeOpener} onClose={() => setNoticeOpener(null)}>
      <Text style={{ maxWidth: "22rem", display: "block" }}>{t("ASSISTANT_NOTICE_LONG")}</Text>
    </Popover> : null}
    </>
  );
}
