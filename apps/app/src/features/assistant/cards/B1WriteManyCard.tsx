import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button, MessageStrip, Text } from "@ui5/webcomponents-react";
import { useI18n } from "../../../i18n.ts";
import { orpc } from "../../../orpc.ts";
import { ObjectCard } from "./kit.tsx";
import type { CardCtx } from "./registry.tsx";

// A bulk SAP write (tool `b1_write_many`; bulk spec 2026-12-02): every record it will change, before →
// after, with one Post all and Discard. Post all is the user's click (`b1.postMany`, which no tool
// reaches); the outcome — how many posted, which failed and why — goes to the chat as the user's next
// message, so the model can retry only those.

type ManyProposal = {
  op: "updateMany"; entity: string; title: string; fields: string[]; unchanged?: number;
  rows: { key: unknown; etag: string; before: unknown[]; after: unknown[] }[];
};
type ManyPosted = { written: { entity: string; count: number }; failed: { key: unknown; code: string; message: string }[] };
export type B1WriteManyOut = { proposal: ManyProposal } | ManyPosted | { unchanged: number; note: string };

const MUTED = { color: "var(--sapContent_LabelColor)" } as const;
const scalar = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

export function B1WriteManyCard({ out, ctx }: { out: B1WriteManyOut; ctx: CardCtx }) {
  const i18n = useI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const posting = useMutation(orpc.b1.postMany.mutationOptions());
  const [posted, setPosted] = useState<ManyPosted | null>(null);
  const [error, setError] = useState<string | null>(null);

  const outcome = (r: ManyPosted, total: number) => {
    const done = t("ASSISTANT_B1_POSTED_MANY", String(r.written.count), String(total), r.written.entity);
    return r.failed.length
      ? `${done}. ${t("ASSISTANT_B1_FAILED_MANY", String(r.failed.length), r.failed.map((f) => `${scalar(f.key)} (${f.message})`).join(", "))}`
      : done;
  };

  if ("note" in out) return <ObjectCard title={out.note} />;
  const result = "written" in out ? out : posted;
  if (result && !("proposal" in out)) return <ObjectCard title={outcome(result, result.written.count + result.failed.length)} />;

  const p = (out as { proposal: ManyProposal }).proposal;
  const post = () => {
    setError(null);
    posting.mutate({ proposal: p as never }, {
      onSuccess: (r) => {
        const res = r as unknown as ManyPosted;
        setPosted(res);
        ctx.send(outcome(res, p.rows.length));
      },
      onError: (e) => setError(ctx.errorText(e)),
    });
  };
  const open = ctx.answer === undefined && !posted;
  const grid = { display: "grid", gridTemplateColumns: `minmax(6rem, max-content) repeat(${p.fields.length}, 1fr)`, gap: "0.25rem 1rem", alignItems: "baseline" } as const;
  return (
    <ObjectCard title={p.title} subtitle={t("ASSISTANT_B1_PROPOSAL")}
      actions={open ? (
        <>
          <Button design="Emphasized" disabled={ctx.busy || posting.isPending} onClick={post}>{t("ASSISTANT_B1_POST_ALL", String(p.rows.length))}</Button>
          <Button disabled={ctx.busy || posting.isPending} onClick={() => ctx.send(t("ASSISTANT_B1_DISCARDED"))}>{t("ASSISTANT_B1_DISCARD")}</Button>
        </>
      ) : <Text style={MUTED}>{ctx.answer ?? (posted ? outcome(posted, p.rows.length) : "")}</Text>}>
      <div style={{ maxHeight: "20rem", overflow: "auto", padding: "0 1rem 0.75rem" }}>
        <div style={grid}>
          <span />
          {p.fields.map((f) => <Text key={f} style={MUTED}>{f}</Text>)}
          {p.rows.flatMap((r) => [
            <Text key={`${scalar(r.key)}k`}>{scalar(r.key)}</Text>,
            ...p.fields.map((f, i) => (
              <Text key={`${scalar(r.key)}${f}`}><span style={MUTED}>{scalar(r.before[i])}</span>{" → "}{scalar(r.after[i])}</Text>
            )),
          ])}
        </div>
      </div>
      {error ? <MessageStrip design="Negative" hideCloseButton style={{ margin: "0 1rem 0.75rem", width: "auto" }}>{error}</MessageStrip> : null}
    </ObjectCard>
  );
}
