import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IllustratedMessage, Input, Label,
  Link, ObjectPage, ObjectPageHeader, ObjectPageSection, ObjectPageTitle, Popover, ResponsivePopover, Text, Title,
  ToggleButton, Toolbar,
  ToolbarButton, ToolbarItem,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/NoData.js";
import { historyKey, itemsTableOf, type Val } from "@confire/config-engine";
import { orpc, useCurrency } from "../../orpc.ts";
import { confirm } from "@confire/ui/confirm.ts";
import { stepInfo } from "@confire/db/pipeline";
import { StepTag } from "@confire/ui/timeline/StepTag.tsx";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import { chaptersOf, mergeEntries, stepDates } from "@confire/ui/timeline/chapters.ts";
import { JourneyBar } from "@confire/ui/journey/JourneyBar.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { formatLocale } from "@confire/ui/format.ts";
import { toast } from "@confire/ui/toast.ts";
import { configuratorSections } from "@confire/ui/configurator/ConfiguratorForm.tsx";
import { GENERAL_SECTION } from "@confire/ui/configurator/formHelpers.ts";
import { useI18n } from "../../i18n.ts";
import { PriceAnalysis } from "./PriceAnalysis.tsx";
import { CostRail } from "./CostRail.tsx";
import { SimilarConfigs } from "./SimilarConfigs.tsx";
import { configMessages } from "./configMessages.ts";
import { latestDocument, OPEN_DOCUMENT } from "./runView.ts";
import { GeneralForm } from "./GeneralForm.tsx";
import { ProcessFooter } from "./ProcessFooter.tsx";
import { useConfigProcess } from "./useConfigProcess.ts";
import { journeyText } from "./journeyText.ts";
import { MoveMenu, useMoveTo } from "../board/MoveMenu.tsx";
import { PageMessages, useRefusals } from "@confire/ui/PageMessages.tsx";
import { PageBreadcrumbs } from "@confire/ui/PageBreadcrumbs.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { useAssistantShell } from "../../assistant/shell.ts";
import { fieldMarks, sourceTip, type Sources } from "../../assistant/marks.ts";
import type { Source } from "../../assistant/cards/registry.tsx";

type Head = { name: string; modelId: string; customer: { cardCode: string; cardName: string } | null; pipelineId?: string };

// The General fields the configurator waits for: the form shows once none is missing.
const GENERAL = new Set(["name_required", "customer_required", "batches_required"]);

// One scrolling page — General, the model's sections, Candidates and Similar configurations — with
// the cost rail beside every section, and one finalizing action in the footer once everything the
// quote needs is filled. The server computes everything on the page (configs.get's view); this draws
// it, sends what the user changed, and waits for the answer.
// A client's request opens on its project page (RequestOverview: the timeline, Reassign, Attach); this
// is its configuration, at /configs/<id>/configuration.
// `new` (/configs/new) is the General form alone: there is no id yet, and nothing that reads one
// runs before the configuration exists.
export function ConfigProcessPage({ id = "", new: isNew = false, projectId }: {
  id?: string; new?: boolean;
  /** /configs/new?project=<id>: file the new configuration in that project */
  projectId?: string;
}) {
  const i18n = useI18n();
  const ui = useUiI18n();
  // getText reads `this`; a bare pass into the pure helpers would lose it.
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const currency = useCurrency();
  // The ObjectPage's root: the scroller the rail sticks in, and what a section jump scrolls.
  const [page, setPage] = useState<HTMLElement | null>(null);
  const proc = useConfigProcess(id, isNew, {
    left: (to, msg) => {
      if (msg) toast(t(msg));
      void (to === "list"
        ? navigate({ to: "/$slug/configs" })
        : navigate({ to: "/$slug/configs/$id", params: { id: to.id }, replace: isNew }));
    },
  });
  const { q, view, project, form, selection, queue } = proc;
  const getKey = orpc.configs.get.queryKey({ input: { id } });
  // SAP, off the page's path: an order, delivery or invoice made in SAP moves the step on, then the
  // page redraws with it (the request overview does the same).
  const progress = useQuery({ ...orpc.configs.progress.queryOptions({ input: { id } }), enabled: !isNew, retry: false });
  useEffect(() => { if (progress.data?.changed) void qc.invalidateQueries({ queryKey: getKey }); }, [progress.data]);
  // What opens the messages by itself: an edit the server refused, a calculation that failed, a
  // create that did not go through. Never an edit on its way, never a warning.
  const refused = useRefusals(
    queue.error?.refused ? queue.error : null,
    view?.calculation.state === "failed" ? `calc:${view.calculation.message ?? ""}` : null,
    proc.create.error,
  );

  // The batch quantity the items grid and the rail are priced at. Read through `batches` below, so
  // a deleted quantity falls back to the first rather than pricing at one that no longer exists.
  const [viewQty, setViewQty] = useState<number | null>(null);
  const [railOpen, setRailOpen] = useState(true);
  // Whether the footer is mounted. It outlives `showFooter` by its out animation, which is what
  // clears this; `showFooter` turning true sets it straight away (below).
  const [footerUp, setFooterUp] = useState(false);

  // A client's request (spec §10): the company and the assignee. Its decisions are moves, like any
  // configuration's (pipelines spec §5.4): each one moves the step, so the page, the lists and the
  // timeline all refetch rather than patch (useMoveTo).
  const request = view?.request ?? null;
  const mover = useMoveTo();
  const deciding = mover.pending;
  const model = view?.model;
  // A DocEntry means something only in the SAP company it was posted in: elsewhere there is no
  // quotation to open, and quoting creates one (the server decides the same way).
  const quotationHere = !!project && project.b1DocEntry !== null && project.b1Company === view?.sapCompany;
  // Where it stands on its pipeline: what a move, the lock and the title read.
  const cur = view && project ? stepInfo(view.pipeline.steps, project.step, !!request) : null;
  // The title opens the latest document SAP made of it, which SAP's moves name; the progress bar's
  // dates are its moves' too.
  const timeline = useQuery({ ...orpc.timeline.list.queryOptions({ input: { configId: id } }), enabled: !isNew });
  const doc = quotationHere
    ? latestDocument({ pastQuote: !!cur?.fixed && cur.fixed !== "quoted", b1DocEntry: project.b1DocEntry! }, timeline.data?.events)
    : null;
  // What the General form shows and writes. A new configuration holds its fields here until name
  // and model are both set (create needs both); that creates it, and it opens at its own URL.
  const [fresh, setFresh] = useState<Head>({ name: "", modelId: "", customer: null });
  // A new configuration's pipeline: the workspace's configuration pipelines, staff's default first.
  const pipelines = useQuery({ ...orpc.pipelines.list.queryOptions(), enabled: isNew });
  const configPipelines = (pipelines.data ?? []).filter((p) => p.kind === "config");
  const pipelineId = fresh.pipelineId ?? configPipelines.find((p) => p.defaultFor === "internal")?.id;
  const create = (next: Head) => proc.create.mutate({ ...next, ...(pipelineId ? { pipelineId } : {}), ...(projectId ? { projectId } : {}) });
  const head: Head = project ?? fresh;
  const save = (patch: Partial<Pick<Head, "name" | "customer">>) => {
    if (!isNew) return proc.commit(patch);
    const next = { ...fresh, ...patch };
    setFresh(next);
    if (next.name && next.modelId) create(next);
  };
  const switchModel = (modelId: string) => {
    if (!isNew) return proc.update.mutate({ id, modelId });
    const next = { ...fresh, modelId };
    setFresh(next);
    if (next.name) create(next);
  };
  const batches = project?.batches ?? [];
  const tables = project?.tables ?? {};
  const entries = project?.entries ?? {};
  // The server's lock (assertWritable fences every write; canEdit is its rule 4): a custom, editable step
  // before the first fixed one, staff's turn. The page goes read-only rather than letting every edit walk
  // into that error.
  const locked = !!view && !view.canEdit;
  // Anything a model switch would throw away, the pending edit included, so the field locks on the
  // first change rather than when its answer lands.
  const modelLocked = Object.keys(entries).length > 0 || Object.values(tables).some((rows) => rows.length > 0) || queue.busy;
  // Only the Model select reads the list; once it is read-only, the payload's own model names itself.
  const models = useQuery({
    ...orpc.configs.models.queryOptions(),
    enabled: !modelLocked && (isNew || (!!project && !locked && !request)),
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

  const general = (
    <GeneralForm locked={locked} request={!!request} head={head}
      batches={isNew ? undefined : batches}
      modelName={model?.name} models={models.data ?? []}
      saving={proc.update.isPending || proc.create.isPending} modelLocked={modelLocked}
      pipeline={isNew && configPipelines.length > 1 && pipelineId ? {
        value: pipelineId, options: configPipelines, onChange: (v) => setFresh((f) => ({ ...f, pipelineId: v })),
      } : undefined}
      onSave={save} onModel={switchModel} onBatches={(next) => proc.commit({ batches: next })} />
  );

  if (isNew) {
    return (
      <ObjectPage titleArea={
        <ObjectPageTitle header={<Title>{t("CONFIG_NEW")}</Title>}
          breadcrumbs={<PageBreadcrumbs items={[{ text: t("NAV_CONFIGS"), to: "/configs" }]} current={t("CONFIG_NEW")} />}
          actionsBar={
            <Toolbar design="Transparent">
              <ToolbarItem overflowPriority="NeverOverflow">
                <PageMessages openOn={refused} onSection={() => {}} messages={proc.create.error ? [{
                  id: "create", type: "Negative", text: proc.create.error.message, detail: t("CONFIG_CHANGE_FAILED"),
                  group: t("CONFIG_GENERAL"), section: GENERAL_SECTION,
                }] : []} />
              </ToolbarItem>
            </Toolbar>
          } />
      }>
        <ObjectPageSection id={GENERAL_SECTION} titleText={t("CONFIG_GENERAL")}>
          {general}
        </ObjectPageSection>
      </ObjectPage>
    );
  }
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
  // Nothing missing, and not locked. The quote itself waits for a current calculation (below).
  const ready = !locked && view.missing.length === 0;
  // The moves staff may make from here (configs.get's, movesFor). The step right after this one, when it
  // is a custom step and staff's turn, is the footer's own button (Accept, on a request); reopening —
  // out of quoted, back to the custom step before it — is the title's; the rest are Move to ▾. They
  // finalize, so they live in the footer (Fiori) — never in the header toolbar.
  const steps = view.pipeline.steps;
  const after = cur ? steps[cur.index + 1] : undefined;
  const nextMove = cur?.turn === "staff" && after && !after.fixed ? view.moves.find((m) => m.to === after.key) : undefined;
  const reopenTo = cur?.fixed === "quoted"
    ? steps.slice(0, cur.index).findLast((s) => !s.fixed && (s.outcome ?? "open") !== "lost")?.key : undefined;
  const menuMoves = view.moves.filter((m) => m.to !== nextMove?.to && m.to !== reopenTo);
  const moveTo = (to: string) => void mover.run(id, to, { steps, portal: !!request, cardName: request?.cardName }).catch(() => {});
  const label = (key: string) => stepLabel(steps.find((s) => s.key === key) ?? { key }, (k) => ui.getText(k));
  // A done step's date: the move into it (stepDates), "29 Oct".
  const keys = view.journey.labels.map((s) => s.key);
  const dates = stepDates(chaptersOf(mergeEntries(timeline.data?.events, undefined), keys), keys.length)
    .map((d) => (d === undefined ? undefined : new Date(d).toLocaleDateString(formatLocale(), { day: "numeric", month: "short" })));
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
  const quoting = ready && view.calculation.state === "current" && candidates.rows.length > 0 && !needsPick && !queue.error;
  const showFooter = quoting || !!nextMove || menuMoves.length > 0;
  if (showFooter && !footerUp) setFooterUp(true);
  // Focus first: focus entering the content is what sets the ObjectPage's scroll padding (the sticky
  // title and anchor bar), so the section lands below them rather than under.
  const goSection = (section: string) => {
    const el = page?.querySelector<HTMLElement>(`[id="ObjectPageSection-${section}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "start" });
  };
  const finalize = () => void navigate({ to: "/$slug/configs/quote", search: { ids: [id] } });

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
    syncError: proc.sync.error as Error | null,
    writeError: queue.error,
    configErrors: [proc.update.error, proc.duplicate.error, proc.remove.error, mover.error] as (Error | null)[],
    locked: locked && cur ? { step: cur, request: !!request } : false,
  });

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
      quote={quoting ? {
        text: quotationHere ? t("CONFIG_UPDATE_QUOTE") : t("CONFIG_CREATE_QUOTE"),
        pending: queue.busy || deciding,
        onClick: finalize,
      } : null}
      // Not while an edit is still saving: a move may lock the configuration, and the edit with it.
      next={nextMove ? { text: label(nextMove.to), disabled: deciding || queue.busy, onClick: () => moveTo(nextMove.to) } : null}
      menu={menuMoves.length ? (
        <MoveMenu moves={menuMoves} steps={steps} portal={!!request} disabled={deciding || queue.busy} onMove={moveTo} />
      ) : null} />
  );

  return (
    <>
    <ObjectPage
      ref={setPage}
      titleArea={
        <ObjectPageTitle
          breadcrumbs={request
            ? <PageBreadcrumbs current={t("CONFIG_CONFIGURATION")}
                items={[{ text: t("NAV_REQUESTS"), to: "/requests" }, { text: project.name.trim() || t("CONFIG_NEW"), to: `/configs/${id}` }]} />
            : <PageBreadcrumbs items={[{ text: t("NAV_CONFIGS"), to: "/configs" }]} current={project.name.trim() || t("CONFIG_NEW")} />}
          header={<Title>{project.name.trim() || t("CONFIG_NEW")}</Title>}
          subHeader={
            <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
              {request ? (
                <Text>{t("CONFIG_REQUEST_SUB", request.cardName, request.assigneeName ? t("CONFIG_ASSIGNED", request.assigneeName) : t("CONFIG_NOT_ACCEPTED"))}</Text>
              ) : project.customer?.cardName ? <Text>{project.customer.cardName}</Text> : null}
              {/* Its folder (pipelines spec §5.6), when it is filed in one. */}
              {view.folder ? (
                <Link icon="folder-blank" onClick={() => void navigate({ to: "/$slug/projects/$id", params: { id: view.folder!.id } })}>
                  {view.folder.name}
                </Link>
              ) : null}
              {/* The step's "passed when" (pipelines spec §5.2): what moving on asks for. */}
              {cur?.criteria?.length ? (
                <ul aria-label={t("CONFIG_CRITERIA")} style={{ margin: 0, paddingInlineStart: "1.25rem" }}>
                  {cur.criteria.map((c, i) => <li key={i}><Text>{c}</Text></li>)}
                </ul>
              ) : null}
            </div>
          }
          navigationBar={
            <Toolbar design="Transparent">
              {/* A Toolbar only measures — and overflows — its own item types: the two plain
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
              <ToolbarButton icon="synchronize" design="Transparent" disabled={proc.sync.isPending}
                tooltip={t("CONFIG_REFRESH_SAP")}
                onClick={() => proc.sync.mutate({ id }, {
                  onSuccess: (r) => toast(!r.tables ? t("CONFIG_TOAST_SYNC_NONE")
                    : r.tables === 1 ? t("CONFIG_TOAST_SYNCED_ONE", String(r.count))
                    : t("CONFIG_TOAST_SYNCED_MANY", String(r.count), String(r.tables))),
                })} />
              {doc ? (
                <ToolbarButton icon="document-text" design="Transparent" text={t(OPEN_DOCUMENT[doc.entity]!)}
                  onClick={() => navigate({
                    to: "/$slug/b1/$entity/$key",
                    params: { entity: doc.entity, key: String(doc.docEntry) },
                  })} />
              ) : null}
            </Toolbar>
          }
          actionsBar={
            <Toolbar design="Transparent">
              {/* Only from quoted (the server's rule too): past it SAP has an order a re-quote would not reach. */}
              {reopenTo ? (
                <ToolbarButton icon="edit" design="Transparent" disabled={deciding} tooltip={t("CONFIG_REOPEN_TIP")}
                  text={t("CONFIG_REOPEN")} onClick={() => moveTo(reopenTo)} />
              ) : null}
              <ToolbarButton icon="copy" design="Transparent" disabled={queue.busy || proc.duplicate.isPending}
                tooltip={queue.busy ? t("CONFIG_CALCULATING") : t("CONFIG_DUPLICATE_TIP")}
                text={proc.duplicate.isPending ? t("CONFIG_DUPLICATING") : t("CONFIG_DUPLICATE")}
                onClick={() => proc.duplicate.mutate({ id })} />
              {/* A client's request is declined, never deleted (the server refuses it too). */}
              {/* A reopened draft still has its quotation in SAP: the server refuses to orphan it. */}
              {request ? null : <ToolbarButton icon="delete" design="Transparent" disabled={locked || project.b1DocEntry !== null || proc.remove.isPending}
                tooltip={locked || project.b1DocEntry !== null ? t("CONFIG_DELETE_LOCKED") : t("CONFIG_DELETE_TIP")}
                text={t("CONFIG_DELETE")}
                onClick={async () => {
                  if (await confirm({
                    title: t("CONFIG_DELETE_TITLE"),
                    // Same fallback as the title: a configuration may predate required names.
                    message: t("CONFIG_DELETE_ONE", project.name.trim() || t("CONFIG_NEW")),
                    actionText: t("CONFIG_DELETE"), destructive: true,
                  })) proc.remove.mutate({ ids: [id] });
                }} />}
            </Toolbar>
          }>
          <StepTag step={view.stepView} style={{ alignSelf: "center" }} />
        </ObjectPageTitle>
      }
      // A configuration's progress; a request's is its overview page's, one step back.
      headerArea={request ? undefined : (
        <ObjectPageHeader>
          <div style={{ width: "100%", maxWidth: "60rem" }}>
            <JourneyBar side="internal" step={view.journey.step} next={view.journey.next} labels={view.journey.labels}
              dates={dates} {...journeyText(t, (k) => ui.getText(k), view.journey)} />
          </div>
        </ObjectPageHeader>
      )}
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
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            {/* The model's margin until this configuration sets its own. An engine input like the
                batches: a change recalculates every candidate. */}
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
            {/* The prices are the calculation's own, so they render with the agent off. A pending edit
                is about to replace these candidates, so they stop taking picks. */}
            {candidates.rows.length > 0 ? (
              <PriceAnalysis model={model.definition} candidates={candidates} selection={selection}
                onSelect={proc.pick} disabled={locked || queue.editing} loading={queue.editing && queue.sending} />
            ) : (
              <IllustratedMessage name="NoData" design="Medium" titleText={t("CONFIG_NO_CANDIDATES")}
                subtitleText={t("CONFIG_NO_CANDIDATES_SUB")} />
            )}
          </div>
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
    <ResponsivePopover open={!!markOpen && !!markSource} opener={markOpen?.opener} headerText={t("ASSISTANT_MARK_TITLE")}
      onClose={() => setMarkOpen(null)}>
      {markSource ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "22rem" }}>
          <Text style={{ color: "var(--sapContent_LabelColor)" }}>
            {"chat" in markSource ? t("ASSISTANT_MARK_CHAT")
              : markSource.page === null ? markSource.file : t("ASSISTANT_MARK_PAGE", markSource.file, String(markSource.page))}
          </Text>
          <Text style={{ fontStyle: "italic" }}>“{"chat" in markSource ? markSource.chat : markSource.quote}”</Text>
          {"quote" in markSource && String(marked!.value) !== markSource.quote.trim()
            ? <Text>{t("ASSISTANT_MARK_READ", Array.isArray(marked!.value) ? marked!.value.join(", ") : String(marked!.value))}</Text> : null}
        </div>
      ) : null}
    </ResponsivePopover>
    <Popover open={!!noticeOpener} opener={noticeOpener ?? undefined} onClose={() => setNoticeOpener(null)}>
      <Text style={{ maxWidth: "22rem", display: "block" }}>{t("ASSISTANT_NOTICE_LONG")}</Text>
    </Popover>
    </>
  );
}
