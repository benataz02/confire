import { useMemo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { diffWords } from "diff";
import {
  BusyIndicator, Button, DynamicPage, DynamicPageTitle, FlexBox, Label, List, ListItemStandard, MessageStrip,
  SegmentedButton, SegmentedButtonItem, Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow, Tag, Text, Title,
} from "@ui5/webcomponents-react";
import { PageBreadcrumbs } from "@confire/ui/PageBreadcrumbs.tsx";
import { formatLocale } from "@confire/ui/format.ts";
import { toast } from "@confire/ui/toast.ts";
import { orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { useModelDraft } from "./draftScope.tsx";
import type { Translate } from "./builderMessages.ts";
import { AREA_OF, modelChanges, type Change, type Labels } from "@confire/config-engine";
import { diffLabels, restoreBlock } from "./versionDiff.ts";

// A model's versions (spec 2026-11-13-model-versions-design.md): the list, one version's changes
// against the one before it or against the current model, and Restore, which loads the version
// into the builder as unsaved edits — the admin's Save is what restores it.

/** `vs` absent = against the previous version */
export type VersionsSearch = { v?: number; vs?: "current" };
type Line = Awaited<ReturnType<typeof orpc.models.versions.call>>[number];

const when = (d: Date) => d.toLocaleString(formatLocale(), { dateStyle: "short", timeStyle: "short" });

/** One line's summary: what kind of write it was, or which tabs a save changed. */
function summary(l: Line, t: Translate, labels: Labels): string {
  const d = l.detail ?? {};
  switch (l.kind) {
    case "baseline": return t("MODEL_VERSION_BASELINE");
    case "create": return t("MODEL_VERSION_CREATED");
    case "copy": return t("MODEL_VERSION_COPIED", `${d.fromName ?? ""}${d.fromVersion ? ` v${d.fromVersion}` : ""}`);
    case "rename": return t("MODEL_VERSION_RENAMED", d.from ?? "", d.to ?? "");
    case "save":
      if (d.restoredFrom) return t("MODEL_VERSION_RESTORED", String(d.restoredFrom));
      return [...new Set((l.changed ?? []).map((k) => labels.areas[AREA_OF[k] ?? ""] ?? k))].join(", ");
  }
}

const REMOVED = { color: "var(--sapNegativeTextColor)", textDecoration: "line-through" };
const ADDED = { color: "var(--sapPositiveTextColor)", fontWeight: "bold" };

/** Before and after, with the words that differ marked where both are text. */
function sides(c: Change): [ReactNode, ReactNode] {
  if (c.kind !== "changed" || c.before === undefined || c.after === undefined) return [c.before, c.after];
  const parts = diffWords(c.before, c.after);
  return [
    parts.filter((p) => !p.added).map((p, i) => <span key={i} style={p.removed ? REMOVED : undefined}>{p.value}</span>),
    parts.filter((p) => !p.removed).map((p, i) => <span key={i} style={p.added ? ADDED : undefined}>{p.value}</span>),
  ];
}

const KIND_TAG = { added: "Positive", removed: "Negative", moved: "Information" } as const;

function ChangeTable({ area, changes, t }: { area: string; changes: Change[]; t: Translate }) {
  const cell = { whiteSpace: "pre-wrap", wordBreak: "break-word" } as const;
  return (
    <FlexBox direction="Column" style={{ gap: "0.25rem" }}>
      <Title level="H5">{area}</Title>
      <Table accessibleName={area} headerRow={
        <TableHeaderRow>
          <TableHeaderCell width="20%">{t("MODEL_VERSION_ITEM")}</TableHeaderCell>
          <TableHeaderCell width="20%">{t("MODEL_VERSION_FIELD")}</TableHeaderCell>
          <TableHeaderCell>{t("MODEL_VERSION_BEFORE")}</TableHeaderCell>
          <TableHeaderCell>{t("MODEL_VERSION_AFTER")}</TableHeaderCell>
        </TableHeaderRow>
      }>
        {changes.map((c, i) => {
          const [before, after] = sides(c);
          return (
            <TableRow key={i} rowKey={String(i)}>
              <TableCell><Text style={cell}>{c.item ?? ""}</Text></TableCell>
              <TableCell>
                <FlexBox alignItems="Center" wrap="Wrap" style={{ gap: "0.25rem" }}>
                  <Text style={cell}>{c.field}</Text>
                  {c.kind === "changed" ? null : <Tag design={KIND_TAG[c.kind]} hideStateIcon>{t(`MODEL_VERSION_${c.kind.toUpperCase()}`)}</Tag>}
                </FlexBox>
              </TableCell>
              <TableCell><Text style={cell}>{before}</Text></TableCell>
              <TableCell><Text style={cell}>{after}</Text></TableCell>
            </TableRow>
          );
        })}
      </Table>
    </FlexBox>
  );
}

export function VersionsPage({ search }: { search: VersionsSearch }) {
  const i18n = useI18n();
  const t: Translate = (key, ...params) => i18n.getText(key, ...params);
  const m = useModelDraft();
  const id = m.id!; // the route exists only under a saved model
  const navigate = useNavigate({ from: "/$slug" });
  const labels = useMemo(() => diffLabels(t), [i18n]);
  const go = (s: Partial<VersionsSearch>) =>
    void navigate({ to: "/$slug/models/$id/versions", params: { id }, search: { ...search, ...s }, replace: true });

  const list = useQuery(orpc.models.versions.queryOptions({ input: { id } }));
  const lines = list.data ?? [];
  const selected = lines.find((l) => l.version === search.v) ?? lines[0];
  const newest = lines[0];
  const older = selected ? lines[lines.indexOf(selected) + 1] : undefined;
  // The pair compared: this version against the one before it, or against the current model.
  const [from, to] = search.vs === "current" ? [selected, newest] : [older, selected];
  const snap = (v: number | undefined) => ({ ...orpc.models.version.queryOptions({ input: { id, version: v ?? 0 } }), enabled: v !== undefined });
  const a = useQuery(snap(from?.version));
  const b = useQuery(snap(to?.version));
  const mine = useQuery(snap(selected?.version));
  const latest = useQuery(snap(newest?.version));
  // What would make Restore say something untrue (versionDiff's restoreBlock); unknown until loaded.
  const block = mine.data && latest.data ? restoreBlock(m.record.baseline ?? m.record.formData, latest.data, mine.data) : undefined;
  const refusal = m.record.dirty ? t("MODEL_VERSION_RESTORE_DIRTY")
    : block === "stale" ? t("MODEL_VERSION_RESTORE_STALE")
    : block === "same" ? t("MODEL_VERSION_RESTORE_SAME")
    : undefined;
  const changes = useMemo(() => (a.data && b.data ? modelChanges(a.data, b.data, labels) : []), [a.data, b.data, labels]);
  const areas = useMemo(() => {
    const by = new Map<string, Change[]>();
    for (const c of changes) by.set(c.area, [...(by.get(c.area) ?? []), c]);
    return [...by];
  }, [changes]);

  const name = m.def.name.trim() || t("MODEL_THIS_MODEL");
  const error = (list.error ?? a.error ?? b.error) as Error | null;
  const comparing = (from && a.isPending) || (to && b.isPending);

  return (
    <DynamicPage
      titleArea={
        <DynamicPageTitle heading={<Title>{t("MODEL_VERSIONS")}</Title>} subheading={<Label>{name}</Label>}
          breadcrumbs={<PageBreadcrumbs items={[{ text: t("NAV_MODELS"), to: "/models" }, { text: name, to: `/models/${id}` }]}
            current={t("MODEL_VERSIONS")} />} />
      }>
      <FlexBox wrap="Wrap" style={{ gap: "1rem", padding: "1rem 0" }}>
        <List style={{ flex: "0 1 22rem", minWidth: "16rem" }} selectionMode="SingleAuto" accessibleName={t("MODEL_VERSIONS")}
          noDataText={list.isPending ? undefined : t("MODEL_VERSION_NONE")} loading={list.isPending} loadingDelay={0}
          onSelectionChange={(e) => {
            const v = Number(e.detail.selectedItems[0]?.dataset.version);
            if (v) go({ v });
          }}>
          {lines.map((l) => (
            // What changed first and wrapped, never cut: it is what the line is read for.
            <ListItemStandard key={l.version} data-version={l.version} selected={l === selected} wrappingType="Normal"
              text={t("MODEL_VERSION_N", String(l.version))} additionalText={when(l.savedAt)}
              description={`${summary(l, t, labels)} · ${l.savedByName ?? "—"}`} />
          ))}
        </List>
        {selected ? (
          <FlexBox direction="Column" style={{ flex: "1 1 30rem", minWidth: 0, gap: "1rem" }}>
            <FlexBox alignItems="Center" wrap="Wrap" style={{ gap: "0.75rem" }}>
              <Title level="H4">{t("MODEL_VERSION_N", String(selected.version))}</Title>
              <SegmentedButton accessibleName={t("MODEL_VERSIONS")}
                onSelectionChange={(e) => go({ vs: e.detail.selectedItems[0]?.dataset.vs === "current" ? "current" : undefined })}>
                <SegmentedButtonItem data-vs="previous" selected={search.vs !== "current"}>{t("MODEL_VERSION_THIS")}</SegmentedButtonItem>
                <SegmentedButtonItem data-vs="current" selected={search.vs === "current"}>{t("MODEL_VERSION_VS_CURRENT")}</SegmentedButtonItem>
              </SegmentedButton>
              {selected !== newest ? (
                <Button icon="history" style={{ marginInlineStart: "auto" }} disabled={!!refusal || block !== null}
                  tooltip={refusal}
                  onClick={() => {
                    m.restore(selected.version, mine.data!.definition);
                    void navigate({ to: "/$slug/models/$id", params: { id } });
                    toast(t("MODEL_VERSION_LOADED", String(selected.version)));
                  }}>
                  {t("MODEL_VERSION_RESTORE")}
                </Button>
              ) : null}
            </FlexBox>
            {error ? <MessageStrip design="Negative" hideCloseButton>{error.message}</MessageStrip>
              : !from ? <MessageStrip design="Information" hideCloseButton>{t("MODEL_VERSION_FIRST")}</MessageStrip>
              : comparing ? <BusyIndicator active delay={0} style={{ alignSelf: "center", marginTop: "2rem" }} />
              : !changes.length ? <Text>{t("MODEL_VERSION_SAME")}</Text>
              : areas.map(([area, cs]) => <ChangeTable key={area} area={area} changes={cs} t={t} />)}
          </FlexBox>
        ) : null}
      </FlexBox>
    </DynamicPage>
  );
}
