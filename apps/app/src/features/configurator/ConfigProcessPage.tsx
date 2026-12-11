import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  IllustratedMessage, Input, Label, Link, ObjectPageSection, Popover, ResponsivePopover, Text, ToggleButton, ToolbarItem,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/NoData.js";
import { historyKey, type Val } from "@confire/config-engine";
import { orpc, useCurrency, useIsAdmin } from "../../orpc.ts";
import { lifecycleOf, stepInfo } from "@confire/db/lifecycle";
import { toast } from "@confire/ui/feedback/toast.ts";
import { configuratorSections } from "@confire/ui/configurator/ConfiguratorForm.tsx";
import { ConfiguratorPage } from "@confire/ui/configurator/ConfiguratorPage.tsx";
import { GridForm } from "@confire/ui/list-report/Grid.tsx";
import { EntityLink } from "@confire/ui/shell/EntityLink.tsx";
import { useI18n } from "../../i18n.ts";
import { PriceAnalysis } from "./PriceAnalysis.tsx";
import { CostRail } from "./CostRail.tsx";
import { SimilarConfigs } from "./SimilarConfigs.tsx";
import { configMessages } from "./configMessages.ts";
import { useConfigProcess } from "./useConfigProcess.ts";
import { quotationName } from "../docs/quotations/name.ts";
import { useRefusals } from "@confire/ui/feedback/PageMessages.tsx";
import type { Crumb } from "@confire/ui/shell/PageBreadcrumbs.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useAssistantShell } from "../assistant/shell.ts";
import { fieldMarks, sourceTip, type Sources } from "../assistant/marks.ts";
import type { Source } from "../assistant/cards/registry.tsx";

// The General fields the configurator waits for: the form shows once none is missing.
const GENERAL = new Set(["name_required", "batches_required"]);

// A configuration (configure-lines spec §5.7), staff's side of @confire/ui's ConfiguratorPage: the model's sections,
// Candidates and Similar configurations, with the cost rail beside every section. The server computes everything on
// the page (configs.get's view); this draws it, previews what the user changed, and waits for the answer. Drawn over
// the quotation form it was opened from (`back`, its onPress: Configure.tsx), it opens editing and Save or Cancel go
// back there, whose configured lines take this configuration's prices. On its own (an assistant's link), a posted
// quotation's is view only: it is edited from its quotation's Edit.
export function ConfigProcessPage({ id, back }: { id: string; back?: Crumb & { onPress: () => void } }) {
  const i18n = useI18n();
  // getText reads `this`; a bare pass into the pure helpers would lose it.
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const currency = useCurrency();
  const isAdmin = useIsAdmin();
  // The ObjectPage's root: the scroller the rail sticks in.
  const [page, setPage] = useState<HTMLElement | null>(null);
  const proc = useConfigProcess(id);
  const { q, view, project, form, selection, queue } = proc;
  // The SAP quotation it was posted on (the view's pointer, never the URL's): the trail's name, read live.
  const docEntry = view?.project.docEntry ?? null;
  const quotation = useQuery({
    ...orpc.entities.one.queryOptions({ input: { entity: "Quotations", key: docEntry ?? 0 } }), enabled: docEntry !== null && !back,
  }).data;
  // The trail: the form it is drawn over, else the posted quotation, else its request.
  const crumb: Crumb | null = back
    ?? (docEntry !== null
      ? { text: quotationName(t, { DocNum: quotation?.row.DocNum ?? docEntry }), to: `/Quotations/${docEntry}` }
      : view?.project.requestId ? { text: t("NAV_REQUESTS"), to: `/Requests/${view.project.requestId}` }
      : null);
  const { edit } = proc;
  // What opens the messages by itself: an edit the server refused, a calculation that failed. Never an edit on
  // its way, never a warning.
  const refused = useRefusals(
    queue.error?.refused ? queue.error : null,
    view?.canEdit && view.calculation.state === "failed" ? `calc:${view.calculation.message ?? ""}` : null,
  );

  const [railOpen, setRailOpen] = useState(true);

  const model = view?.model;
  // The extras; the view's `batches` are every quantity priced, the lines' own first.
  const batches = project?.batches ?? [];
  const tables = project?.tables ?? {};
  const entries = project?.entries ?? {};
  // The server's lock (every write is fenced): no Edit rather than every edit walking into that error. Not editing,
  // the page shows the configuration as stored.
  const readOnly = !!view && !view.canEdit;
  const locked = readOnly || !edit.editing;
  const viewOnly = docEntry !== null && !back;
  // Posted: read-only because it is quoted (its quotation's edit writes it).
  const cur = docEntry !== null ? stepInfo(lifecycleOf({ beas: true }), "quoted") : null;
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
  // The rail prices the lines' own quantity, the view's first.
  const cost = view.costs[0];
  // What the candidates are priced at: the typed one while it is on its way, else the view's.
  const margin = queue.pending?.margin ?? view.margin;

  // Fills only empty params, never a read-only one; the server takes it from there. A line field the past row
  // matched on is the quotation's to change, not this page's. Nothing to fill is not an edit.
  const copyValues = (values: Record<string, Val>) => {
    const empty = (v: unknown) => v === undefined || v === null || v === "";
    const set: Record<string, Val> = {};
    for (const m of model.definition.history?.mappings ?? []) {
      const v = values[historyKey(m)];
      if (v === null || v === undefined || m.table) continue;
      if (empty(entries[m.param]) && model.definition.parameters.some((p) => p.key === m.param && !p.readonly)) set[m.param] = v;
    }
    const n = Object.keys(set).length;
    if (n) proc.commit({ set });
    toast(n === 0 ? t("CONFIG_TOAST_FILLED_NONE") : n === 1 ? t("CONFIG_TOAST_FILLED_ONE") : t("CONFIG_TOAST_FILLED_MANY", String(n)));
  };

  // A read-only configuration has nothing to configure, so the rail starts collapsed and stays that way.
  const railShown = railOpen && !readOnly;

  // No ObjectPageHeader and no message strips: everything the page has to say is one list behind
  // the title's MessageViewButton, grouped by the section it belongs to.
  const messages = configMessages({
    t, model: model.definition,
    missing: view.missing, issues: view.issues, form, calculation: view.calculation,
    writeError: queue.error,
    configErrors: [],
    locked: readOnly && cur ? { step: cur } : false,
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
    ? <CostRail page={page} cost={cost} lines={view.lines} cur={currency} busy={queue.busy} footerUp={edit.editing} />
    : null;

  // Read-only has no edit to lose, so a locked page shows its configuration regardless.
  const configurable = headReady || locked;

  return (
    <>
    <ConfiguratorPage pageRef={setPage} name={project.name} crumbs={[
      { text: t("NAV_QUOTATIONS"), to: "/Quotations" }, ...(crumb ? [crumb] : []),
    ]} product={{
      name: model.name,
      // The model builder is admin-only: everyone else reads its name (adminProcedure is the boundary).
      value: isAdmin ? <EntityLink route="/models" target={project.modelId}>{model.name}</EntityLink> : undefined,
    }}
      editor={edit} version={new Date(q.data!.project.updatedAt).toISOString()} canEdit={!!view.canEdit && !viewOnly}
      onBack={back?.onPress} messages={messages} refused={refused} lineCount={view.lineCount} batches={batches}
      tools={
        // A toggle, so the pressed state is announced — Fiori's trigger for side content.
        <ToolbarItem overflowPriority="NeverOverflow">
          <ToggleButton design="Transparent" disabled={locked} pressed={railShown}
            icon={railShown ? "close-command-field" : "open-command-field"}
            tooltip={locked ? t("CONFIG_READONLY_RAIL") : railShown ? t("CONFIG_HIDE_INSIGHTS") : t("CONFIG_SHOW_INSIGHTS")}
            onClick={() => setRailOpen((o) => !o)} />
        </ToolbarItem>
      }
      // The local AI notice, interactive (Fiori: a quotation is high-stakes): once, while any value the assistant
      // read is still on the page.
      generalTop={anyRead ? (
        <Link design="Subtle" accessibilityAttributes={{ hasPopup: "dialog" }}
          onClick={(e) => setNoticeOpener(e.currentTarget as HTMLElement)}>{t("ASSISTANT_NOTICE")}</Link>
      ) : null}
      generalBottom={configurable ? null : (
        <IllustratedMessage name="NoData" design="Small" titleText={t("CONFIG_COMPLETE_GENERAL")}
          subtitleText={t("CONFIG_COMPLETE_GENERAL_SUB")} />
      )}>
      {[
        ...(configurable ? configuratorSections({
          model: model.definition, form, tables: view.tables,
          marks, onMarkPress: pressMark,
          rows: tables, readOnly: locked, querySource: { modelId: project.modelId }, formulaOverride: true,
          onChange: (key, v) => proc.commit(v === undefined ? { unset: [key] } : { set: { [key]: v } }),
          onRowsChange: (key, rows) => proc.commit({ tables: { [key]: rows } }),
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
            <SimilarConfigs configId={id} model={model.definition} entries={entries} onCopy={copyValues} />
          </ObjectPageSection>
        ),
      ]}
    </ConfiguratorPage>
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
