import { useCallback, useMemo } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { pipelineName, pipelineProblems, SEEDED_STEPS, type DealStep } from "@confire/db/crm";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { ObjectPageSkeleton, PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import type { RecordIssues } from "@confire/ui/object-page/useObjectRecord.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { Row, Section } from "@confire/ui/types.ts";
import { t as headT, title } from "../../../../head.ts";
import { orpc, useIsAdmin } from "../../../../orpc.ts";
import { PipelineCanvas } from "../../../../features/crm/PipelineCanvas.tsx";
import { useCrmInvalidate, useT } from "../../../../features/crm/shared.tsx";

// One pipeline (CRM spec 2026-11-23 §5.3): an ObjectPage with an explicit Save whose canvas is the steps.
// pipelineProblems is the record's `validate`, the same gate the server applies on save; a step deals sit
// on cannot be deleted (the canvas disables it, the server refuses it). Admins edit; members read.

export const Route = createFileRoute("/$slug/crm/pipelines/$id")({
  head: () => title(headT("CRM_PIPELINE")),
  component: function PipelineRoute() {
    const { id } = Route.useParams();
    return id === "new" ? <PipelinePage key="new" /> : <Loaded key={id} id={id} />;
  },
});

// Not `Loaded`: a type sharing the component's name kept both in the entry (the code splitter counts the type as a use).
type Pipeline = { id: string; name: string; steps: DealStep[]; isDefault: boolean; deals: Record<string, number> };

function Loaded({ id }: { id: string }) {
  const q = useQuery(orpc.crm.pipelines.list.queryOptions());
  if (q.error) return <PageError error={q.error} />;
  const p = q.data?.find((x) => x.id === id);
  if (q.data && !p) return <PageError error={new Error("404")} />;
  return p ? <PipelinePage p={p} /> : <ObjectPageSkeleton />;
}

function PipelinePage({ p }: { p?: Pipeline }) {
  const t = useT();
  const navigate = useNavigate({ from: "/$slug" });
  const invalidate = useCrmInvalidate();
  const admin = useIsAdmin();
  const save = useMutation(orpc.crm.pipelines.save.mutationOptions());
  const data = useMemo<Row>(() => ({
    name: p ? pipelineName(p.name, t) : "",
    isDefault: p?.isDefault ?? false,
    // A new pipeline starts from the seeded steps, which already pass.
    steps: p?.steps ?? SEEDED_STEPS.map((s) => ({ ...s })),
  }), [p]);
  const sections = useMemo<Section[]>(() => [
    {
      id: "general", label: t("CRM_SECTION_GENERAL"),
      fields: [
        { key: "name", label: t("CRM_NAME"), required: true, validators: { maxLength: 80 } },
        { key: "isDefault", label: t("CRM_DEFAULT"), type: "boolean", help: t("CRM_DEFAULT_HELP"), disabled: () => !!p?.isDefault },
      ],
    },
    { id: "canvas", label: t("CRM_STEPS") },
  ], [t("CRM_NAME"), p?.isDefault]);
  const labelOf = (steps: DealStep[], key: string | null) => (key ? steps.find((s) => s.key === key)?.label ?? t(`CRM_STEP_${key.toUpperCase()}`) : "");
  const validate = useCallback((r: Row): RecordIssues => {
    const steps = r.steps as DealStep[];
    return {
      fields: String(r.name ?? "").trim() ? {} : { name: t("CRM_PIPELINE_NEED_NAME") },
      other: pipelineProblems(steps).map((x, i) => ({
        id: `${x.step ?? "*"}:${x.field}:${i}`, text: t(x.code), detail: labelOf(steps, x.step) || undefined, section: "canvas",
        anchor: x.step ? `[data-step="${x.step}"]` : undefined,
      })),
    };
  }, [t("CRM_NAME")]);

  return (
    <ObjectPage entity="crm:pipeline" localViews data={data} sections={sections} isNew={!p} alwaysEdit={admin} readonly={!admin} validate={validate}
      onLeave={() => navigate({ to: "/$slug/crm/pipelines" })}
      onSave={async (_diff, { formData }) => {
        // The seeded name stays stored in English while unchanged, so every language still translates it.
        const name = p && String(formData.name) === pipelineName(p.name, t) ? p.name : String(formData.name).trim();
        const r = await save.mutateAsync({ id: p?.id, name, steps: formData.steps as DealStep[], isDefault: !!formData.isDefault });
        invalidate();
        toast(t("CRM_PIPELINE_SAVED"));
        if (!p) await navigate({ to: "/$slug/crm/pipelines/$id", params: { id: r.id }, replace: true });
      }}
      header={{ titleField: "name", createTitle: t("CRM_NEW_PIPELINE") }}
      breadcrumbs={[{ text: t("CRM_PIPELINES"), to: "/crm/pipelines" }]}
      sectionTemplates={{
        canvas: (ctx) => {
          const steps = ctx.formData.steps as DealStep[];
          const problems: Record<string, string[]> = {};
          for (const x of pipelineProblems(steps)) if (x.step) (problems[x.step] ??= []).push(t(x.code));
          return <PipelineCanvas steps={steps} editable={ctx.isEditMode} counts={p?.deals ?? {}} problems={problems}
            onChange={(next) => ctx.updateField("steps", next)} />;
        },
      }} />
  );
}
