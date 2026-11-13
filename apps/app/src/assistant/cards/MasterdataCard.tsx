import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, MessageStrip, Text } from "@ui5/webcomponents-react";
import { useI18n } from "../../i18n.ts";
import { client } from "../../orpc.ts";
import { masterdataChanged, storeMasterdata, type MasterdataSave } from "../../components/masterdata/store.ts";
import { ObjectCard } from "./kit.tsx";
import type { CardCtx } from "./registry.tsx";

// A masterdata the chat proposes (tool `masterdata_propose`; model-assistant spec §6): exactly what
// will be stored, with Create and Discard. Create is the admin's click and runs the editor's own save
// (`storeMasterdata`: a query stores what its test read answers); either outcome, a refusal
// included, goes to the chat as the admin's next message, so the model knows.

type Row = { id: string; name: string } & Record<string, unknown>;
export type MasterdataProposal = { proposal: { op: "create" | "update"; before?: Row; after: MasterdataSave } };

const MUTED = { color: "var(--sapContent_LabelColor)" } as const;
const GRID = { display: "grid", gridTemplateColumns: "minmax(6rem, max-content) 1fr", gap: "0.25rem 1rem", padding: "0 1rem 0.75rem", alignItems: "baseline" } as const;
const SHOWN_ROWS = 20;

const cell = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));

/** What a masterdata holds, as label/value lines: a table's columns and first rows, a query's source. */
function facts(m: MasterdataSave, t: (k: string, ...a: string[]) => string): [string, string][] {
  if (m.kind === "table") {
    return [
      [t("ASSISTANT_MD_COLUMNS"), m.columns.map((c) => `${c.label || c.key} (${c.key})`).join(", ")],
      ...m.rows.slice(0, SHOWN_ROWS).map((r, i): [string, string] => [`#${i + 1}`, r.map(cell).join(" · ")]),
      ...(m.rows.length > SHOWN_ROWS ? [["", t("ASSISTANT_MD_MORE_ROWS", String(m.rows.length - SHOWN_ROWS))] as [string, string]] : []),
    ];
  }
  const q = m.query;
  return [
    [t("ASSISTANT_MD_SOURCE"), `${q.target === "beas" ? "Beas" : "SAP Business One"} · ${q.query.entitySet}`],
    ...(q.query.filter ? [[t("ASSISTANT_MD_FILTER"), q.query.filter] as [string, string]] : []),
    [t("ASSISTANT_MD_COLUMNS"), q.columns.join(", ")],
  ];
}

/** The stored row an update replaces, in one line: what changes is shown in full below it. */
function brief(r: Row, t: (k: string, ...a: string[]) => string): string {
  const q = r.query as { entitySet?: string; query?: { entitySet?: string }; columns?: string[] } | null | undefined;
  if (r.kind === "query") return `${q?.query?.entitySet ?? ""} · ${(q?.columns ?? []).join(", ")}`;
  const cols = (r.columns as { key: string }[] | undefined ?? []).map((c) => c.key).join(", ");
  return `${t("ASSISTANT_MD_ROWS", String(r.rowTotal ?? (r.rows as unknown[] | undefined)?.length ?? 0))} · ${cols}`;
}

export function MasterdataCard({ out, ctx }: { out: MasterdataProposal; ctx: CardCtx }) {
  const i18n = useI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { op, before, after } = out.proposal;
  const renamed = op === "update" && before && before.name !== after.name;

  const create = async () => {
    setError(null);
    setSaving(true);
    try {
      const { id } = await storeMasterdata(
        { queryPage: (i) => client.masterdata.queryPage(i), save: (i) => client.masterdata.save(i) },
        { ...after, ...(op === "update" && before ? { id: before.id } : {}) },
      );
      await masterdataChanged(qc);
      // A query's cache refills behind; the builder's check needs only its columns, stored already.
      if (after.kind === "query") void client.masterdata.sync({ id }).finally(() => void masterdataChanged(qc));
      ctx.send(t("ASSISTANT_MD_STORED", after.name));
    } catch (e) {
      const why = ctx.errorText(e);
      setError(why);
      ctx.send(t("ASSISTANT_MD_REFUSED", after.name, why));
    } finally {
      setSaving(false);
    }
  };

  const open = ctx.answer === undefined;
  return (
    <ObjectCard title={after.name} subtitle={t(op === "update" ? "ASSISTANT_MD_UPDATE" : "ASSISTANT_MD_PROPOSAL")}
      actions={open ? (
        <>
          <Button design="Emphasized" disabled={ctx.busy || saving} onClick={() => void create()}>{t("ASSISTANT_MD_CREATE")}</Button>
          <Button disabled={ctx.busy || saving} onClick={() => ctx.send(t("ASSISTANT_MD_DISCARDED", after.name))}>{t("ASSISTANT_MD_DISCARD")}</Button>
        </>
      ) : <Text style={MUTED}>{ctx.answer}</Text>}>
      {before ? (
        <div style={GRID}>
          <Text style={MUTED}>{t("ASSISTANT_MD_BEFORE")}</Text>
          <Text style={MUTED}>{brief(before, t)}</Text>
        </div>
      ) : null}
      {renamed ? <Text style={{ ...MUTED, padding: "0 1rem 0.5rem", display: "block" }}>{t("ASSISTANT_MD_RENAME", before.name, after.name)}</Text> : null}
      <div style={GRID}>
        {facts(after, t).flatMap(([label, value], i) => [
          <Text key={`${i}l`} style={MUTED}>{label}</Text>,
          <Text key={`${i}v`}>{value}</Text>,
        ])}
      </div>
      {error ? <MessageStrip design="Negative" hideCloseButton style={{ margin: "0 1rem 0.75rem", width: "auto" }}>{error}</MessageStrip> : null}
    </ObjectCard>
  );
}
