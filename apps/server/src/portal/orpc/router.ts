import { licenseOf } from "@confire/db/license";
import { isInternalMember, portalAuthedProcedure, seatOf, tenantOf } from "./base.ts";
import { hasWorkspace, portalSeats } from "../members.ts";
import { brandOf, onboardingRouter } from "./onboarding.ts";
import { homeRouter } from "./home.ts";
import { companyRouter } from "./company.ts";
import { quotationsRouter } from "./quotations.ts";
import { orderedBeforeProcedure, requestsRouter } from "./requests.ts";
import { blocksRouter, modelsRouter } from "./blocks.ts";
import { viewsRouter } from "./views.ts";
import { docsRouter } from "./docs.ts";
import { notificationsRouter } from "./notifications.ts";
import { tenantCurrency } from "../../sap/b1.ts";
import { rememberActiveOrganization } from "../../platform/auth.ts";
import { appTenantUrl, TENANT_HEADER } from "../../platform/tenant.ts";

export const portalRouter = {
  /** Who am I on this supplier's portal? Signed in (UNAUTHORIZED otherwise), whose portal (the
   *  tenant and its branding), and one of three states: a seat (`company`), the supplier's own staff
   *  (`internal` — every other builder refuses them), or neither (`company: null`, onboarding).
   *  It resolves the state itself, like the internal `me`, so the shell can say which it is. A seat
   *  makes this supplier the session's active organization, where the dispatcher lands next time. */
  me: portalAuthedProcedure.handler(async ({ context }) => {
    const tenant = await tenantOf(context.headers.get(TENANT_HEADER));
    const { id, name, givenName, familyName, email, image, emailVerified, preferences } = context.user;
    const internal = await isInternalMember(tenant.id, id);
    // A supplier without the Portal license has no portal: the shell shows its "not available" page.
    const license = (await licenseOf(tenant.id)).effective;
    const available = license.portal;
    const company = internal ? null : ((await seatOf(tenant.id, id)) ?? null);
    if (company && available) await rememberActiveOrganization(context.session, tenant.id);
    const [seats, workspace] = await Promise.all([portalSeats(id), hasWorkspace(id)]);
    return {
      user: { id, name, givenName: givenName ?? null, familyName: familyName ?? null, email, image: image ?? null, emailVerified, preferences: preferences ?? null },
      // Branded (D20): the display name, logo and accent the supplier picked, over its own.
      tenant: await brandOf(tenant.id),
      internal,
      // Where the supplier's own staff belong: the same tenant's workspace.
      internalAppUrl: internal ? appTenantUrl(tenant.slug) : null,
      company,
      available,
      // Configured products (Add configured product) need the Configurator besides the Portal.
      configurator: available && license.configurator,
      // What every money figure is in (the internal `me` carries it too). Never throws: a down agent
      // costs the symbol, not the shell.
      currency: company && available ? await tenantCurrency(tenant.id) : null,
      // Confire's operator signed in as this user (admin panel): the shell says so, with a way back.
      impersonating: !!context.session.impersonatedBy,
      // How many places this user can go (supplier seats, plus a workspace of their own, any supplier's):
      // the user menu offers the /login chooser above one, as "Switch place" when one is a workspace.
      // A seat gained mid-session shows on the next page load.
      places: seats.length + (workspace ? 1 : 0),
      workspace,
    };
  }),

  onboarding: onboardingRouter,
  company: companyRouter,
  models: modelsRouter,
  quotations: quotationsRouter,
  requests: requestsRouter,
  blocks: blocksRouter,
  orderedBefore: orderedBeforeProcedure,
  views: viewsRouter,
  docs: docsRouter,
  home: homeRouter,
  notifications: notificationsRouter,
};

export type PortalRouter = typeof portalRouter;
