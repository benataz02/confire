import { useEffect } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BusyIndicator, Button, MessageStrip, Modals, Text, ToolbarButton } from "@ui5/webcomponents-react";
import { ProjectOverview } from "@confire/ui/project/ProjectOverview.tsx";
import { useUiI18n } from "@confire/ui/i18n.ts";
import type { TimelineEvent } from "@confire/ui/timeline/ProjectTimeline.tsx";
import { confirm, promptNote } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { formatLocale, parseIsoDate } from "@confire/ui/format/format.ts";
import { PageBreadcrumbs } from "@confire/ui/shell/PageBreadcrumbs.tsx";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { money } from "@confire/ui/format/money.ts";
import { uploadFile } from "@confire/ui/files.ts";
import { client, meQuery, orpc, type Me } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";
import { journeyTexts } from "../../../features/projects/Journey.tsx";

// A project's page (client-project-page spec, "The project page"): where it stands on its lifecycle, the
// conversation, and the client's moves on it (pipelines spec §5.4, the payload's `moves`) — Accept/Decline
// on the latest quotation (forward / back from quoted), Withdraw (the undo) on its latest send. The
// configuration itself is its own page ($id_.configuration.tsx), the title's first action.

export const Route = createFileRoute("/$slug/projects/$id")({
  // Warms the query the page reads (same key), so a hover's preload has the project ready by the click.
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(orpc.projects.get.queryOptions({ input: { id: params.id } })),
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  return <ProjectPage key={id} id={id} />;
}

type Payload = Awaited<ReturnType<typeof client.projects.get>>;

type Moved = { to: string; from: string; by: string };
const lastMove = (events: TimelineEvent[] | undefined, is: (m: Moved) => boolean) =>
  events?.findLast((e) => e.kind === "moved" && is(e.payload as Moved));

function ProjectPage({ id }: { id: string }) {
  const i18n = useI18n();
  const t = (key: string, ...args: (string | number)[]) => i18n.getText(key, ...args);
  const uiBundle = useUiI18n();
  const ui = (k: string) => uiBundle.getText(k);
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const me = useQuery(meQuery).data as Me & { company: NonNullable<Me["company"]> };
  const buyer = me.company.role !== "viewer";
  const currency = me.currency ?? undefined;
  const supplier = me.tenant.name;

  const getKey = orpc.projects.get.queryOptions({ input: { id } }).queryKey;
  const q = useQuery(orpc.projects.get.queryOptions({ input: { id } }));
  const timelineKey = orpc.timeline.list.queryOptions({ input: { configId: id } }).queryKey;
  const timeline = useQuery(orpc.timeline.list.queryOptions({ input: { configId: id } }));
  // Live SAP, separate on purpose: a down agent costs these rows (and the quote's figures), never the page.
  const documents = useQuery({ ...orpc.timeline.documents.queryOptions({ input: { configId: id } }), retry: false });
  // Only while its figures show: beside an answerable quotation.
  const quotation = useQuery({
    ...orpc.projects.quotation.queryOptions({ input: { id } }),
    enabled: buyer && q.data?.project.step === "quoted" && q.data.moves.length > 0, retry: false,
  });
  // SAP, off the page's path: brings the stored SAP step up to date, then the project redraws with it.
  const progress = useQuery({ ...orpc.projects.progress.queryOptions({ input: { id } }), retry: false });
  useEffect(() => { if (progress.data?.changed) void qc.invalidateQueries({ queryKey: getKey }); }, [progress.data]);

  // A failure is a MessageBox: the actions sit in the title and on timeline entries, with no field to
  // put it on (as PrintActions' is).
  const failed = (e: Error) => void Modals.showMessageBox({ type: "Error", titleText: t("PORTAL_CHANGE_FAILED"), children: e.message });
  // A move: the list, the timeline and the documents all moved with it.
  const moved = (msg: string) => (p: Payload) => {
    qc.setQueryData(getKey, p);
    void qc.invalidateQueries({ queryKey: orpc.projects.rows.key() });
    void qc.invalidateQueries({ queryKey: timelineKey });
    toast(msg);
  };
  const move = useMutation(orpc.projects.move.mutationOptions({ onError: failed }));
  const moveTo = (to: string, toastText: string, note?: string | null) =>
    move.mutate({ id, to, ...(note ? { note } : {}) }, { onSuccess: moved(toastText) });
  const remove = useMutation(orpc.projects.remove.mutationOptions({
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: orpc.projects.rows.key() });
      toast(t("PORTAL_TOAST_DELETED"));
      void navigate({ to: "/$slug/projects" });
    },
    onError: failed,
  }));
  const comment = useMutation(orpc.timeline.comment.mutationOptions({
    onSuccess: () => void qc.invalidateQueries({ queryKey: timelineKey }),
  }));
  const acting = move.isPending || remove.isPending;

  const p = q.data;
  if (q.isPending) return <BusyIndicator active delay={0} style={{ width: "100%", marginTop: "4rem" }} />;
  if (q.error) return <PageError error={q.error} />;
  if (!p) return null;

  const { next } = p.journey;
  // The client's moves (movesFor): out of quoted, forward accepts the quote and back declines it; the undo
  // withdraws its own last send.
  const onQuote = p.project.step === "quoted";
  const accept = buyer && onQuote ? p.moves.find((m) => m.kind === "forward") : undefined;
  const decline = buyer && onQuote ? p.moves.find((m) => m.kind === "back") : undefined;
  const undo = buyer ? p.moves.find((m) => m.kind === "undo") : undefined;
  const answerable = !!(accept || decline);

  const answer = async (yes: boolean) => {
    const note = yes
      ? await promptNote({ title: t("PORTAL_ACCEPT_QUOTE"), actionText: t("PORTAL_ACCEPT"), message: t("PORTAL_ACCEPT_QUOTE_MESSAGE", supplier), label: t("PORTAL_NOTE_OPTIONAL") })
      : await promptNote({ title: t("PORTAL_DECLINE_QUOTE_TITLE"), actionText: t("PORTAL_DECLINE"), message: t("PORTAL_DECLINE_QUOTE_MESSAGE", supplier), label: t("PORTAL_NOTE_OPTIONAL") });
    if (note === null) return;
    moveTo((yes ? accept : decline)!.to, t(yes ? "PORTAL_TOAST_QUOTE_ACCEPTED" : "PORTAL_TOAST_QUOTE_DECLINED", supplier), note);
  };

  // The decisions sit on the entries they answer: the latest quotation, the client's latest send.
  const quoted = lastMove(timeline.data?.events, (m) => m.to === "quoted");
  const sent = lastMove(timeline.data?.events, (m) => m.by === "client");
  const entryActions = (e: TimelineEvent) => {
    // The entry has the quotation's Preview; this adds SAP's figures and the answer.
    if (answerable && e.id === quoted?.id) {
      const qd = quotation.data;
      const cur = qd?.currency || currency;
      return (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem", alignSelf: "stretch" }}>
          {quotation.error ? (
            <MessageStrip design="Critical" hideCloseButton>{t("PORTAL_QUOTE_UNAVAILABLE", quotation.error.message)}</MessageStrip>
          ) : qd ? (
            <Text style={{ fontFamily: "var(--sapFontBoldFamily)" }}>
              {/* Joined here: a .properties value loses its leading space (PORTAL_QUOTE_VALID's " · "). */}
              {[t("PORTAL_TOTAL_AMOUNT", money(qd.docTotal, cur)),
                qd.validUntil && t("PORTAL_QUOTE_VALID", parseIsoDate(qd.validUntil)?.toLocaleDateString(formatLocale()) ?? "")].filter(Boolean).join(" ")}
            </Text>
          ) : quotation.fetchStatus === "fetching" ? <BusyIndicator active delay={0} size="S" /> : null}
          <span style={{ flex: 1 }} />
          {decline ? <Button design="Negative" disabled={acting} onClick={() => void answer(false)}>{t("PORTAL_DECLINE")}</Button> : null}
          {accept ? <Button design="Positive" disabled={acting} onClick={() => void answer(true)}>{t("PORTAL_ACCEPT_QUOTE")}</Button> : null}
        </div>
      );
    }
    if (undo && e.id === sent?.id)
      return <Button disabled={acting} onClick={() => moveTo(undo.to, t("PORTAL_TOAST_WITHDRAWN"))}>{t("PORTAL_WITHDRAW")}</Button>;
    return null;
  };

  const openConfig = () => void navigate({ to: "/$slug/projects/$id/configuration", params: { id } });
  // Emphasized when the configuration is the client's work now: a draft to finish, changes asked for.
  const work = buyer && (next === "finish" || next === "changes") ? next : null;

  return (
    <ProjectOverview side="external" title={p.project.name} subtitle={p.model.name}
      breadcrumbs={<PageBreadcrumbs items={[{ text: t("PORTAL_PROJECTS"), to: "/projects" }]} current={p.project.name} />}
      step={p.stepView}
      actions={
        <>
          <ToolbarButton design={work ? "Emphasized" : "Transparent"} onClick={openConfig}
            text={t(work === "finish" ? "PORTAL_CONTINUE_CONFIGURING" : work === "changes" ? "PORTAL_MAKE_CHANGES" : "PORTAL_OPEN_CONFIGURATION")} />
          {/* Only the client's own private draft (the server's rule too). */}
          {buyer && next === "finish" ? (
            <ToolbarButton icon="delete" design="Transparent" text={t("PORTAL_DELETE")} disabled={acting}
              onClick={async () => {
                if (await confirm({ title: t("PORTAL_DELETE_PROJECT"), message: t("PORTAL_DELETE_PROJECT_MESSAGE", p.project.name), actionText: t("PORTAL_DELETE"), destructive: true }))
                  remove.mutate({ id });
              }} />
          ) : null}
        </>
      }
      journey={{ ...p.journey, ...journeyTexts(t, ui, p.journey, supplier) }}
      timeline={{
        side: "external", currency, lifecycle: p.lifecycle,
        events: timeline.data?.events,
        loading: timeline.isPending, error: timeline.error as Error | null,
        documents: documents.data, documentsError: documents.error as Error | null,
        onComment: (note) => comment.mutateAsync({ configId: id, note }),
        // Buyers and owners attach files; viewers read and comment (§4.2).
        onUpload: buyer ? (file) => uploadFile(id, file).then(() => qc.invalidateQueries({ queryKey: timelineKey })) : undefined,
        onOpenDocument: (entity, key) => void navigate({ to: "/$slug/docs/$entity/$key", params: { entity, key: String(key) } }),
        canPreview: true, entryActions,
      }} />
  );
}
