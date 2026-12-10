import { useEffect } from "react";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button, Card, CardHeader, FlexBox, IllustratedMessage, List, ListItemStandard, MessageStrip, ObjectPage, ObjectPageSection, ObjectPageTitle,
  Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow, TableRowActionNavigation, Text, Title,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/NoEntries.js";
import "@ui5/webcomponents-fiori/dist/illustrations/NoData.js";
import { Tile } from "@confire/ui/home/Tile.tsx";
import { StepCell } from "@confire/ui/timeline/StepTag.tsx";
import { RouterLink } from "@confire/ui/shell/RouterLink.tsx";
import { money } from "@confire/ui/format/money.ts";
import { formatDate } from "@confire/ui/format/format.ts";
import { useGreeting } from "@confire/ui/home/greeting.ts";
import { client, meQuery, orpc } from "../../orpc.ts";
import { DOC_PAGES } from "../../features/documents/documents.ts";
import { mayDraft, quotationTitle, requestTitle } from "../../features/quotations/quotation.ts";
import { useI18n } from "../../i18n.ts";

// The portal home (spec 2026-11-06-portal-home; quotations spec §5.7): the company's open requests and quotations
// and the status or step each is on, with the to-dos as tiles above them and the latest documents below. The server
// decides every step and figure; Postgres and SAP are separate calls, so a down agent costs the quotations, the
// steps' refresh and the documents, never the requests.
export const Route = createFileRoute("/$slug/")({ component: Home });

type HomeInquiry = Awaited<ReturnType<typeof client.home.overview>>["inquiries"][number];

/** Where a row opens: a request's page, or the quotation's by its DocEntry (Tile's way: the slug the current one). */
const linkOf = (r: HomeInquiry) => ({ to: `/$slug${r.docEntry === null ? `/Requests/${r.id}` : `/Quotations/${r.docEntry}`}` as string });

/** The latest documents' words: Documents' own, and a quotation's (it lives under Quotations). */
const LATEST = { ...DOC_PAGES, Quotations: { icon: "sales-quote", numKey: "PORTAL_QUOTATION_NUM" } };

/** A date-only string is a calendar day, not UTC midnight (which shows the day before west of Greenwich). */
const day = (at: string) => formatDate(new Date(at.length === 10 ? `${at}T00:00` : at), "dayMonth");

function Home() {
  const i18n = useI18n();
  const t = (key: string, ...params: (string | number)[]) => i18n.getText(key, ...params.map(String));
  const navigate = useNavigate({ from: "/$slug" });
  const router = useRouter();
  const qc = useQueryClient();
  // Primed by $slug's beforeLoad, which only lets a user with a seat through.
  const me = useQuery(meQuery).data!;
  const overview = useQuery(orpc.home.overview.queryOptions());
  // SAP, off the page's path: walks the posted quotations, then the overview redraws with their steps.
  const progress = useQuery({ ...orpc.home.progress.queryOptions(), retry: false });
  const documents = useQuery({ ...orpc.home.documents.queryOptions(), retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: orpc.home.overview.key() });
  useEffect(() => { if (progress.data?.changed) void refresh(); }, [progress.data]);
  const pin = useMutation(orpc.home.pin.mutationOptions({ onSuccess: refresh }));

  const canCreate = mayDraft(me.company!.role);
  const newRequest = () => void navigate({ to: "/$slug/Requests", hash: "create" });
  const open = (r: HomeInquiry) => void navigate(linkOf(r));
  // The whole row opens it, so hovering it preloads as the name's link does.
  const preload = (r: HomeInquiry) => void router.preloadRoute({ from: "/$slug", ...linkOf(r) }).catch(() => undefined);
  const { greeting, today } = useGreeting(me.user);
  const f = overview.data?.figures;
  const sapError = progress.error ?? documents.error;

  // When it reached its step; what is to answer, for how much.
  const since = (r: HomeInquiry) =>
    r.answer && r.total !== null ? `${day(r.at)} · ${money(r.total, r.currency || me.currency || undefined)}` : day(r.at);

  return (
    <ObjectPage
      hidePinButton
      titleArea={
        <ObjectPageTitle
          header={<Title>{greeting}</Title>}
          subHeader={<Text>{t("PORTAL_HOME_OVERLINE", today, me.company!.cardName, me.tenant.name)}</Text>}
        />
      }
    >
      {/* The staff home's launchpad squares. Each figure opens the requests or quotations list on what it counts (the
          server's figuresOf, portal/orpc/home.ts: the same filters). */}
      <ObjectPageSection id="actions" titleText={t("PORTAL_HOME_QUICK_ACTIONS")}>
        <div className="cf-tiles">
          {canCreate ? <Tile title={t("PORTAL_HOME_NEW_REQUEST")} icon="add" to="/Requests" hash="create" /> : null}
          <Tile title={t("PORTAL_HOME_SENT", me.tenant.name)} icon="paper-plane" loading={overview.isPending} value={f?.sent}
            to="/Requests" search={{ Status: "submitted" }} />
          <Tile title={t("PORTAL_HOME_NEED_ANSWER")} icon="message-warning" loading={overview.isPending}
            value={f?.needAnswer} state={f?.needAnswer ? "Critical" : undefined} to="/Quotations" search={{ Step: "quoted", FromPortal: "yes" }} />
          <Tile title={t("PORTAL_HOME_WITH_SUPPLIER", me.tenant.name)} icon="process" loading={overview.isPending} value={f?.withSupplier}
            to="/Quotations" search={{ Step: "accepted,reclamation" }} />
          <Tile title={t("PORTAL_HOME_IN_DELIVERY")} icon="shipping-status" loading={overview.isPending} value={f?.inDelivery}
            to="/Quotations" search={{ Step: "ordered,in_production,delivered" }} />
        </div>
      </ObjectPageSection>

      {/* The card's header carries the title (the section's is hidden, kept for the anchor bar) and the link. */}
      <ObjectPageSection id="inquiries" titleText={t("PORTAL_HOME_INQUIRIES")} hideTitleText>
        {overview.error ? <MessageStrip design="Negative" hideCloseButton>{overview.error.message}</MessageStrip> : null}
        <Card accessibleName={t("PORTAL_HOME_INQUIRIES")} header={
          <CardHeader titleText={t("PORTAL_HOME_INQUIRIES")}
            // UI5 pulls the action slot up and out by .5rem (::slotted, sized for a Button's padding):
            // a Link has none, so it would sit above the title's line. Inline wins over ::slotted.
            action={<RouterLink from="/$slug" to="/$slug/Quotations" style={{ top: 0, insetInlineEnd: 0 }}>{t("PORTAL_HOME_ALL_QUOTATIONS")}</RouterLink>} />
        }>
          {overview.data && !overview.data.inquiries.length ? (
            <IllustratedMessage name="NoEntries" design="Spot" titleText={t("PORTAL_HOME_NO_QUOTATIONS")}
              subtitleText={t("PORTAL_HOME_NO_QUOTATIONS_SUB", me.tenant.name)}>
              {canCreate ? <Button icon="add" design="Emphasized" onClick={newRequest}>{t("PORTAL_HOME_NEW_REQUEST")}</Button> : null}
            </IllustratedMessage>
          ) : (
            <Table accessibleName={t("PORTAL_HOME_INQUIRIES")} overflowMode="Popin" loading={overview.isPending} rowActionCount={1}
              onRowClick={(e) => { const r = overview.data?.inquiries.find((x) => x.id === e.detail.row.rowKey); if (r) open(r); }}
              headerRow={
                <TableHeaderRow>
                  {/* The icon button (2.25rem) and the cell's 1rem padding either side: any less and the name covers its edge. */}
                  <TableHeaderCell width="4.25rem"><span /></TableHeaderCell>
                  <TableHeaderCell minWidth="12rem">{t("PORTAL_HOME_COL_INQUIRY")}</TableHeaderCell>
                  <TableHeaderCell minWidth="10rem">{t("PORTAL_STATUS")}</TableHeaderCell>
                </TableHeaderRow>
              }>
              {overview.data?.inquiries.map((r) => (
                // The List below draws a two-line item 5rem high (UI5's fixed height): the rows match it.
                <TableRow key={r.id} rowKey={r.id} interactive style={{ height: "5rem" }} onMouseEnter={() => preload(r)}
                  actions={<TableRowActionNavigation interactive onClick={() => open(r)} />}>
                  <TableCell>
                    {/* The row fires row-click only when the row itself has focus, so this press never opens it. */}
                    <Button design="Transparent" icon={r.pinned ? "pushpin-on" : "pushpin-off"} disabled={pin.isPending}
                      tooltip={t(r.pinned ? "PORTAL_HOME_UNPIN" : "PORTAL_HOME_PIN")} accessibleName={t(r.pinned ? "PORTAL_HOME_UNPIN" : "PORTAL_HOME_PIN")}
                      onClick={() => pin.mutate({ id: r.id, pinned: !r.pinned })} />
                  </TableCell>
                  <TableCell>
                    <FlexBox direction="Column" style={{ gap: "0.125rem" }}>
                      {/* A real href (new tab, middle-click); the router's own navigation and preload on a plain click. */}
                      <RouterLink from="/$slug" {...linkOf(r)} style={{ fontFamily: "var(--sapFontSemiboldDuplexFamily)" }}>
                        {r.docEntry === null ? requestTitle(t, { NumAtCard: r.numAtCard })
                          : [quotationTitle(t, { DocNum: r.docNum }), r.numAtCard].filter(Boolean).join(" · ")}
                      </RouterLink>
                      <Text style={{ color: "var(--sapContent_LabelColor)", fontSize: "var(--sapFontSmallSize)" }}>{since(r)}</Text>
                    </FlexBox>
                  </TableCell>
                  <TableCell><StepCell step={r.stepView} /></TableCell>
                </TableRow>
              ))}
            </Table>
          )}
        </Card>
      </ObjectPageSection>

      <ObjectPageSection id="documents" titleText={t("PORTAL_HOME_LATEST")} hideTitleText>
        {sapError ? <MessageStrip design="Critical" hideCloseButton>{t("PORTAL_HOME_SAP_DOWN", me.tenant.name, sapError.message)}</MessageStrip> : null}
        {documents.error ? null : <Card accessibleName={t("PORTAL_HOME_LATEST")} header={<CardHeader titleText={t("PORTAL_HOME_LATEST")} />}>
          {documents.data && !documents.data.recent.length ? (
            <IllustratedMessage name="NoData" design="Spot" titleText={t("PORTAL_HOME_NO_DOCUMENTS")} />
          ) : (
            <List accessibleName={t("PORTAL_HOME_LATEST")} loading={documents.isPending}>
              {documents.data?.recent.map((d) => (
                <ListItemStandard key={`${d.entity}:${d.docEntry}`} type="Navigation" icon={LATEST[d.entity].icon}
                  description={day(d.docDate)} additionalText={money(d.docTotal, d.currency || me.currency || undefined)}
                  additionalTextState={d.entity === "Invoices" && d.status === "bost_Open" ? "Critical" : "None"}
                  onClick={() => void (d.entity === "Quotations"
                    ? navigate({ to: "/$slug/Quotations/$docEntry", params: { docEntry: String(d.docEntry) } })
                    : navigate({ to: "/$slug/docs/$entity/$key", params: { entity: d.entity, key: String(d.docEntry) } }))}>
                  {t(LATEST[d.entity].numKey, String(d.docNum))}
                </ListItemStandard>
              ))}
            </List>
          )}
        </Card>}
      </ObjectPageSection>
    </ObjectPage>
  );
}
