import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui5/webcomponents-react";
import { pipelineProblems, type DefaultFor, type PipelineProblem, type PipelineStep } from "@confire/db/pipeline";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import type { RecordIssues } from "@confire/ui/object-page/recordState.ts";
import type { PageMessage } from "@confire/ui/PageMessages.tsx";
import { confirm } from "@confire/ui/confirm.ts";
import { toast } from "@confire/ui/toast.ts";
import { useUiI18n } from "@confire/ui/i18n.ts";
import { stepLabel } from "@confire/ui/timeline/stepView.ts";
import type { Row, Section } from "@confire/ui/types.ts";
import { client, orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";
import { Canvas } from "./Canvas.tsx";
import { StepSettings } from "./StepSettings.tsx";
import { nudge } from "./edit.ts";

// One pipeline's page (pipelines spec §5.7): its name, which origin it is the default for, and its steps
// on the canvas — one record with an explicit Save (pipelines.save, the only writer). The record's rule is
// pipelineProblems, the server's too; the in-use checks only the server can make come back as messages.

type Got = Awaited<ReturnType<typeof client.pipelines.get>>;

/** A problem's step and field (`<stepKey>:<field>`), or none for `other`. */
const whereOf = (p: PipelineProblem): { key?: string; field?: string } => {
  if (p.field === "other") return {};
  const [key, field] = p.field.split(":");
  return { key, field };
};

/** `id` absent = New pipeline, starting from the staff default's steps. */
export function PipelinePage({ id }: { id?: string }) {
  const list = useQuery({ ...orpc.pipelines.list.queryOptions(), enabled: !id });
  const start = list.data?.find((p) => p.defaultFor === "internal")?.id;
  const q = useQuery({ ...orpc.pipelines.get.queryOptions({ input: { id: id ?? start ?? "" } }), enabled: !!(id ?? start) });
  if (q.isPending) return <ObjectPageSkeleton />;
  if (q.error) return <PageError error={q.error} />;
  return <Editor got={q.data} isNew={!id} />;
}

function Editor({ got, isNew }: { got: Got; isNew: boolean }) {
  const i18n = useI18n();
  const ui = useUiI18n();
  const t = (key: string, ...p: string[]) => i18n.getText(key, ...p);
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const id = isNew ? undefined : got.id;
  const [data] = useState<Row>(() => (isNew
    ? { name: "", defaultFor: "", steps: got.steps }
    : { name: got.name, defaultFor: got.defaultFor ?? "", steps: got.steps }));
  const [selected, setSelected] = useState<string | null>(null);
  // The server's refusal: the in-use checks need its counts, so they arrive only with a Save.
  const [refused, setRefused] = useState<PipelineProblem[]>([]);

  const word = (steps: PipelineStep[], key: string) => stepLabel(steps.find((s) => s.key === key) ?? { key }, (k) => ui.getText(k));
  const textOf = (p: PipelineProblem) => t(p.code, ...(p.args ?? []));
  const problemsOf = useCallback((r: Row) => pipelineProblems(r.steps as PipelineStep[], "config", { sap: got.sap, portalDefault: r.defaultFor === "portal" }),
    [got.sap]);
  const validate = useCallback((r: Row): RecordIssues => ({
    other: problemsOf(r).map((p, i) => {
      const { key } = whereOf(p);
      return { id: `p${i}`, text: textOf(p), detail: key ? word(r.steps as PipelineStep[], key) : undefined, section: "canvas",
        ...(key ? { anchor: `[data-step="${key}"]` } : {}) };
    }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [problemsOf, i18n]);

  const sections = useMemo<Section[]>(() => [
    { id: "general", label: t("PIPELINE_GENERAL"), fields: [
      { key: "name", label: t("PIPELINE_PIPELINE_NAME"), type: "string", required: true },
      { key: "defaultFor", label: t("PIPELINE_DEFAULT_FOR"), type: "enum", options: [
        { value: "", label: t("PIPELINE_DEFAULT_NONE") },
        { value: "internal", label: t("PIPELINE_DEFAULT_INTERNAL") },
        { value: "portal", label: t("PIPELINE_DEFAULT_PORTAL") },
      ] },
    ] },
    { id: "canvas", label: t("PIPELINE_STEPS") },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [i18n]);

  // An in-use check names the step by its label, else its key: the step's own words instead.
  const refusedText = (p: PipelineProblem) => (p.code.startsWith("PIPELINE_IN_USE") && p.args
    ? t(p.code, word(got.steps, whereOf(p).key!), ...p.args.slice(1)) : textOf(p));
  const messages: PageMessage[] = refused.map((p, i) => ({
    id: `refused:${i}`, type: "Negative", text: refusedText(p), group: t("PIPELINE_STEPS"), section: "canvas",
  }));

  return (
    <ObjectPage entity="Pipeline" localViews data={data} sections={sections} isNew={isNew} alwaysEdit validate={validate}
      onLeave={() => navigate({ to: "/$slug/settings", search: { tab: "pipelines" } })}
      onSave={async (_diff, { formData }) => {
        setRefused([]);
        try {
          const saved = await client.pipelines.save({
            ...(id ? { id } : {}), name: String(formData.name).trim(),
            defaultFor: (formData.defaultFor || null) as DefaultFor | null, steps: formData.steps as PipelineStep[],
          });
          void qc.invalidateQueries({ queryKey: orpc.pipelines.key() });
          toast(t("PIPELINE_TOAST_SAVED"));
          if (!id) await navigate({ to: "/$slug/pipelines/$id", params: { id: saved.id }, replace: true });
          return { ...formData, steps: saved.steps };
        } catch (e) {
          const problems = (e as { data?: { problems?: PipelineProblem[] } }).data?.problems;
          // The problems are the steps' own messages; the save's line just says so (not the server's codes).
          if (problems?.length) { setRefused(problems); throw new Error(t("PIPELINE_REFUSED")); }
          throw e;
        }
      }}
      header={{
        titleField: "name", createTitle: t("PIPELINE_NEW"),
        actions: id ? () => (
          <Button design="Transparent" icon="delete" onClick={async () => {
            if (!(await confirm({ title: t("PIPELINE_DELETE_TITLE"), message: t("PIPELINE_DELETE_MESSAGE", got.name), actionText: t("PIPELINE_DELETE"), destructive: true }))) return;
            try {
              await client.pipelines.remove({ id });
              void qc.invalidateQueries({ queryKey: orpc.pipelines.key() });
              toast(t("PIPELINE_TOAST_DELETED"));
              void navigate({ to: "/$slug/settings", search: { tab: "pipelines" }, ignoreBlocker: true });
            } catch (e) { toast((e as Error).message); }
          }}>{t("PIPELINE_DELETE")}</Button>
        ) : undefined,
      }}
      breadcrumbs={[{ text: t("NAV_SETTINGS"), to: "/settings?tab=pipelines" }]}
      messages={messages}
      sectionTemplates={{
        canvas: (ctx) => {
          const steps = ctx.formData.steps as PipelineStep[];
          const problems = problemsOf(ctx.formData);
          const all = [...problems, ...refused];
          const bad = new Set(all.flatMap((p) => whereOf(p).key ?? []));
          const set = (next: PipelineStep[], select?: string) => { ctx.updateField("steps", next); if (select) setSelected(select); };
          const step = steps.find((s) => s.key === selected);
          const errors = Object.fromEntries(all.flatMap((p) => {
            const { key, field } = whereOf(p);
            return key === selected && field ? [[field, refusedText(p)]] : [];
          }));
          return (
            <div style={{ display: "flex", gap: "1rem", width: "100%", alignItems: "flex-start" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Canvas steps={steps} beas={got.beas} selected={selected} problems={bad} onSelect={setSelected} onChange={set} />
              </div>
              {step ? (
                <StepSettings key={step.key} step={step} errors={errors}
                  canLeft={!!nudge(steps, step.key, -1)} canRight={!!nudge(steps, step.key, 1)}
                  onChange={(next) => set(steps.map((s) => (s.key === step.key ? next : s)))}
                  onLeft={() => set(nudge(steps, step.key, -1)!)} onRight={() => set(nudge(steps, step.key, 1)!)}
                  onDelete={() => { set(steps.filter((s) => s.key !== step.key)); setSelected(null); }}
                  onClose={() => setSelected(null)} />
              ) : null}
            </div>
          );
        },
      }} />
  );
}
