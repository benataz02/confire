import { viewsRouter } from "./routers/views.ts";
import { modelsRouter } from "./routers/models.ts";
import { masterdataRouter } from "./routers/masterdata.ts";
import { configsRouter } from "./routers/configs.ts";
import { entitiesRouter } from "./routers/entities.ts";
import { sapRouter } from "./routers/sap.ts";
import { b1Router } from "./routers/b1.ts";
import { portalCompaniesRouter, portalInvitationsRouter, portalSettingsRouter } from "./routers/portal.ts";
import { requestsRouter, timelineRouter } from "./routers/requests.ts";
import { notificationsRouter } from "./routers/notifications.ts";
import { homeRouter } from "./routers/home.ts";
import { reportsRouter } from "./routers/reports.ts";
import { assistantRouter } from "./routers/assistant.ts";
import { documentMailRouter } from "./routers/document-mail.ts";
import { billingRouter } from "./routers/billing.ts";
import { accessRouter } from "./routers/access.ts";
import { invitationsRouter } from "./routers/invitations.ts";
import { crmRouter } from "./routers/crm.ts";
import { accessOf } from "../sap-access.ts";
import { crmEnabled, sessionProcedure, membershipOf } from "./base.ts";
import { sapOptionalOf } from "../sap-optional.ts";
import { tenantBeas, tenantCurrency } from "../b1.ts";
import { rememberActiveOrganization } from "../auth.ts";
import { TENANT_HEADER } from "../tenant.ts";

export const router = {
  // Who am I in this workspace? One call answers all three questions the app shell asks: signed in
  // (UNAUTHORIZED), staff of the workspace in the path (FORBIDDEN — the membership join IS the
  // check), and with what role. The shell calls it once per page load, so it is also where the
  // session learns its active organization: the dispatcher's landing place on the next /login.
  //
  // `currency` rides along because it answers a fourth shell-wide question — what unit is every
  // money figure in — and this is the one call already primed in $slug's beforeLoad and cached
  // staleTime: Infinity. It is null when SAP has never been reachable; tenantCurrency never throws,
  // so an agent that is down costs a symbol, not the app shell.
  me: sessionProcedure.handler(async ({ context }) => {
    const membership = await membershipOf(context.headers.get(TENANT_HEADER), context.user.id);
    await rememberActiveOrganization(context.session, membership.tenantId);
    return {
      ...membership, user: context.user, currency: await tenantCurrency(membership.tenantId),
      // The agent serves Beas: the side nav, search and home show Beas' pages (Reclamations).
      beas: await tenantBeas(membership.tenantId),
      // Confire's operator signed in as this user (admin panel): the shell says so, with a way back.
      impersonating: !!context.session.impersonatedBy,
      // What this member may do in SAP: the app hides what the server would refuse.
      sap: await accessOf(membership.tenantId, membership.memberId, membership.role),
      // A workspace that runs without SAP (CRM spec §5.3): the shell leaves out the B1 pages and the model builder.
      sapOptional: await sapOptionalOf(membership.tenantId),
      // The CRM is on here (crmEnabled): the side navigation shows it.
      crm: crmEnabled(membership.slug),
    };
  }),
  views: viewsRouter,
  billing: billingRouter,
  access: accessRouter,
  invitations: invitationsRouter,
  models: modelsRouter,
  masterdata: masterdataRouter,
  configs: configsRouter,
  entities: entitiesRouter,
  sap: sapRouter,
  // The assistant's SAP tools (b1-tools spec); `sap` is pairing and status.
  b1: b1Router,
  portalInvitations: portalInvitationsRouter,
  portalCompanies: portalCompaniesRouter,
  portalSettings: portalSettingsRouter,
  requests: requestsRouter,
  timeline: timelineRouter,
  notifications: notificationsRouter,
  home: homeRouter,
  assistant: assistantRouter,
  reports: reportsRouter,
  documentMail: documentMailRouter,
  crm: crmRouter,
};

export type AppRouter = typeof router;
