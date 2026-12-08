import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button, FlexBox, Panel } from "@ui5/webcomponents-react";
import { money } from "@confire/ui/format/money.ts";
import { useI18n } from "../../../i18n.ts";
import { client, orpc, useCurrency } from "../../../orpc.ts";
import type { ConfigView } from "../../configurator/useConfigProcess.ts";
import { candidateLabel } from "../../configurator/runView.ts";
import { ListCard, TableCard } from "./kit.tsx";

// Once nothing is missing (assistant spec §4.1 step 5): one row per design at the lines' own quantity, the picked
// one selected — a change is `configs.select` directly, no model — similar past quotes on request, and the way
// to the configuration's page. Its lines take the picked design's price. The figures are the view's.

export function CandidatesCard({ configId, view }: { configId: string; view: ConfigView }) {
  const i18n = useI18n();
  const t = (k: string, ...a: Array<string | number>) => i18n.getText(k, ...a.map(String));
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const currency = useCurrency();
  const similar = useQuery(orpc.configs.similar.queryOptions({ input: { id: configId, entries: view.project.entries as Record<string, never> } }));
  const rows = view.candidates.rows;
  const qty = view.batches[0];
  const designs = rows.map((r, idx) => {
    const b = r.perBatch.find((x) => x.batchQty === qty);
    return { idx, key: String(idx), label: candidateLabel(t, view.candidates.keys, r.assignment), unitPrice: b?.unitPrice ?? 0, total: b?.total ?? 0 };
  });
  // A lone design needs no pick: it is the configuration's price.
  const picked = view.selection.pick;
  const pick = async (keys: string[]) => {
    const next = keys.find((k) => k !== String(picked)) ?? keys[0];
    const answer = await client.configs.select({ configId, candidateIdx: next === undefined ? null : Number(next) });
    qc.setQueryData(orpc.configs.get.queryKey({ input: { id: configId } }), (prev: ConfigView | undefined) => (prev ? { ...prev, ...answer } : prev));
  };

  return (
    <FlexBox direction="Column" gap="0.5rem">
      <TableCard title={t("ASSISTANT_PER_DESIGN")}
        columns={[{ key: "design", label: t("ASSISTANT_DESIGN") }, { key: "unit", label: t("ASSISTANT_CARD_UNIT_PRICE"), end: true }, { key: "total", label: t("ASSISTANT_TOTAL"), end: true }]}
        rows={designs.map((d) => ({
          id: d.key,
          cells: { design: d.label, unit: money(d.unitPrice, currency), total: money(d.total, currency) },
        }))}
        selected={picked === null ? [] : [String(picked)]} onSelect={(keys) => void pick(keys)}
        footer={
          <Button onClick={() => void navigate({ to: "/$slug/configurations/$cid", params: { cid: configId } })}>{t("ASSISTANT_CARD_OPEN")}</Button>
        } />
      {similar.data?.results.length ? (
        <Panel collapsed headerText={t("ASSISTANT_SIMILAR")} headerLevel="H6">
          <ListCard title={t("ASSISTANT_SIMILAR")} noData={t("ASSISTANT_CARD_NONE")}
            items={similar.data.results.slice(0, 3).map((r, i) => {
              const [head, ...rest] = Object.values(r.display).filter((x) => x !== null && x !== "").map(String);
              return { id: String(i), title: head ?? "—", description: rest.join(" · "), info: `${Math.round(r.score * 100)} %` };
            })} />
        </Panel>
      ) : null}
    </FlexBox>
  );
}
