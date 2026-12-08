import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button, MessageStrip, Text } from "@ui5/webcomponents-react";
import { useI18n } from "../../../i18n.ts";
import { orpc } from "../../../orpc.ts";
import { ObjectCard } from "./kit.tsx";
import type { CardCtx } from "./registry.tsx";

// Posting a quotation to SAP (tool `post_quotation`; configure-lines spec §5.11): a proposal shows what will be
// posted, in the server's words (its lines priced as posting prices them, never the model's), with Post and
// Discard. Post is the user's click (`quotations.post` with the proposal's header, lines and commandId: a retry
// posts no second document); either outcome goes to the chat as the user's next message. A written answer (auto
// mode, or after Post) opens the SAP quotation.

type Proposal = {
  op: "post_quotation"; commandId: string; header: Record<string, unknown>; lines: { ItemCode: string; Quantity: number }[];
  requestId?: string; dealId?: string; title: string; message: string;
};
type Written = { docEntry: number; docNum: number | null };
export type PostQuotationOut = { proposal: Proposal } | { written: Written } | { posted: false; note: string };

const MUTED = { color: "var(--sapContent_LabelColor)" } as const;
/** Refusals a retry cannot fix: the request changed, or the post is not this user's. */
const FINAL = new Set(["CONFLICT", "BAD_REQUEST", "FORBIDDEN", "NOT_FOUND"]);

export function PostQuotationCard({ out, ctx }: { out: PostQuotationOut; ctx: CardCtx }) {
  const i18n = useI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const navigate = useNavigate({ from: "/$slug" });
  const qc = useQueryClient();
  const posting = useMutation(orpc.quotations.post.mutationOptions());
  const [posted, setPosted] = useState<Written | null>(null);
  const [error, setError] = useState<{ text: string; final: boolean } | null>(null);

  if ("posted" in out) return <Text style={MUTED}>{out.note}</Text>;
  const done = "written" in out ? out.written : posted;
  if (done) {
    const open = () => void navigate({ to: "/$slug/$entity/$key", params: { entity: "Quotations", key: String(done.docEntry) } });
    return (
      <ObjectCard title={t("ASSISTANT_QUOTE_POSTED", String(done.docNum ?? done.docEntry))} onOpen={open}
        actions={<Button onClick={open}>{t("ASSISTANT_CARD_OPEN")}</Button>} />
    );
  }

  if (!("proposal" in out)) return null;
  const p = out.proposal;
  const post = () => {
    setError(null);
    const { op: _op, title: _title, message: _message, ...input } = p;
    posting.mutate(input, {
      onSuccess: (r) => {
        setPosted(r);
        void qc.invalidateQueries({ queryKey: orpc.quotations.key() });
        ctx.send(t("ASSISTANT_QUOTE_POSTED", String(r.docNum ?? r.docEntry)));
      },
      onError: (e) => setError({ text: ctx.errorText(e), final: FINAL.has((e as { code?: string }).code ?? "") }),
    });
  };
  const open = ctx.answer === undefined && !error?.final;
  return (
    <ObjectCard title={p.title} subtitle={t("ASSISTANT_B1_PROPOSAL")}
      actions={open ? (
        <>
          <Button design="Emphasized" disabled={ctx.busy || posting.isPending} onClick={post}>{t("ASSISTANT_B1_POST")}</Button>
          <Button disabled={ctx.busy || posting.isPending} onClick={() => ctx.send(t("ASSISTANT_B1_DISCARDED"))}>{t("ASSISTANT_B1_DISCARD")}</Button>
        </>
      ) : ctx.answer !== undefined ? <Text style={MUTED}>{ctx.answer}</Text> : undefined}>
      {/* The server's lines after its title line: the customer, the lines, the total. */}
      <Text style={{ whiteSpace: "pre-line", padding: "0 1rem 0.75rem", display: "block" }}>{p.message.split("\n").slice(1).join("\n")}</Text>
      {error ? <MessageStrip design="Negative" hideCloseButton style={{ margin: "0 1rem 0.75rem", width: "auto" }}>{error.text}</MessageStrip> : null}
    </ObjectCard>
  );
}
