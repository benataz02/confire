import { viewsRouter } from "../views/router.ts";
import { modelsRouter } from "../models/router.ts";
import { masterdataRouter } from "../masterdata/router.ts";
import { configsRouter } from "../configurator/router.ts";
import { entitiesRouter } from "../entities/router.ts";
import { sapRouter } from "../sap/router.ts";
import { b1Router } from "../entities/b1-router.ts";
import { portalCompaniesRouter, portalInvitationsRouter, portalSettingsRouter } from "../portal/staff-router.ts";
import { quotationsRouter } from "../quotations/router.ts";
import { requestsRouter } from "../requests/router.ts";
import { notificationsRouter } from "../notifications/router.ts";
import { homeRouter } from "../home/router.ts";
import { reportsRouter } from "../reports/router.ts";
import { assistantRouter } from "../assistant/router.ts";
import { documentMailRouter } from "../documents/router.ts";
import { licenseRouter } from "../license/router.ts";
import { billingRouter } from "../billing/router.ts";
import { accessRouter } from "../access/router.ts";
import { invitationsRouter } from "../access/invitations-router.ts";
import { crmRouter } from "../crm/router.ts";
import { accessOf } from "../access/sap-access.ts";
import { sessionProcedure, membershipOf } from "./base.ts";
import { sapOptionalOf } from "../sap/sap-optional.ts";
import { portalSeats } from "../portal/members.ts";
import { tenantBeas, tenantCompanyName, tenantCurrency } from "../sap/b1.ts";
import { rememberActiveOrganization } from "../platform/auth.ts";
import { TENANT_HEADER } from "../platform/tenant.ts";
import { effectiveLicense } from "@confire/db/license";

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
    // `me` stays open on an inactive workspace: it is how the shell learns to say so (license.active).
    const { licenseRow, ...membership } = await membershipOf(context.headers.get(TENANT_HEADER), context.user.id);
    await rememberActiveOrganization(context.session, membership.tenantId);
    return {
      ...membership, user: context.user, currency: await tenantCurrency(membership.tenantId),
      // The SAP company's name for the ShellBar; null when SAP has never answered (never throws).
      companyName: await tenantCompanyName(membership.tenantId),
      // The agent serves Beas: the side nav, search and home show Beas' pages (Reclamations).
      beas: await tenantBeas(membership.tenantId),
      // Confire's operator signed in as this user (admin panel): the shell says so, with a way back.
      impersonating: !!context.session.impersonatedBy,
      // Where else this user can go (this workspace plus every portal seat): the user menu's "Switch place"
      // above one. A seat gained mid-session shows on the next page load.
      places: 1 + (await portalSeats(context.user.id)).length,
      // What this member may do in SAP: the app hides what the server would refuse.
      sap: await accessOf(membership.tenantId, membership.memberId, membership.role),
      // A workspace that runs without SAP (CRM spec §5.3): the shell leaves out the B1 pages and the model builder.
      sapOptional: await sapOptionalOf(membership.tenantId),
      // What this workspace may use (licensing spec §5.2): the shell hides what the server would refuse,
      // and a locked add-on's page says when an admin asked for its demo.
      license: {
        ...effectiveLicense(licenseRow),
        configuratorDemoAt: licenseRow?.configuratorDemoAt?.toISOString() ?? null,
        portalDemoAt: licenseRow?.portalDemoAt?.toISOString() ?? null,
        crmDemoAt: licenseRow?.crmDemoAt?.toISOString() ?? null,
      },
    };
  }),
  views: viewsRouter,
  billing: billingRouter,
  license: licenseRouter,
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
  quotations: quotationsRouter,
  requests: requestsRouter,
  notifications: notificationsRouter,
  home: homeRouter,
  assistant: assistantRouter,
  reports: reportsRouter,
  documentMail: documentMailRouter,
  crm: crmRouter,
};

export type AppRouter = typeof router;
