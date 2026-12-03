import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, session } from "@confire/db";
import { adminProcedure } from "../orpc/base.ts";
import { t } from "../platform/i18n/index.ts";
import { requestDemo } from "./license.ts";

// An admin asks Confire for a demo of an add-on the workspace lacks (licensing spec 2026-12-03 §5.5).
export const licenseRouter = {
  requestDemo: adminProcedure.input(z.object({ addon: z.enum(["configurator", "portal", "crm"]) })).handler(async ({ input, context }) => {
    // An operator signed in as a member would put their own demo request in the member's name.
    const [s] = context.sessionId ? await db.select({ by: session.impersonatedBy }).from(session).where(eq(session.id, context.sessionId)) : [];
    if (s?.by) throw new ORPCError("FORBIDDEN", { message: t("DEMO_REQUEST_IMPERSONATING") });
    const { demoAt } = await requestDemo(context.tenantId, input.addon, { userId: context.user.id, name: context.user.name, email: context.user.email });
    return { demoAt: demoAt.toISOString() };
  }),
};
