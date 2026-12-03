import { BillingProfileZ } from "@confire/db";
import { profileOf, saveProfile, tenantInvoices } from "./invoices.ts";
import { pendingAdminProcedure, sessionProcedure } from "../orpc/base.ts";
import { ownedTenant } from "../sap/onboarding.ts";

// The workspace's side of billing (admin-panel spec §5.4): its billing details — asked in onboarding,
// edited in Settings → Billing — and the invoices Confire issued it. Admins only, like Settings; a
// refused save names each bad field (`data.fields`, profileProblems' codes).

export const billingRouter = {
  profile: pendingAdminProcedure.handler(({ context }) => profileOf(context.tenantId)),
  saveProfile: pendingAdminProcedure.input(BillingProfileZ).handler(({ input, context }) => saveProfile(context.tenantId, input, context.userId)),
  invoices: pendingAdminProcedure.handler(({ context }) => tenantInvoices(context.tenantId)),
  /** Onboarding has no workspace in its path yet: the user's one staff workspace, which they administer. */
  saveOnboardingProfile: sessionProcedure.input(BillingProfileZ)
    .handler(async ({ input, context }) => saveProfile(await ownedTenant(context.user.id), input, context.user.id)),
};
