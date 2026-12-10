import { os, ORPCError } from "@orpc/server";
import { operatorDenial, readSession } from "../../platform/auth.ts";

// The admin panel's procedure builders (spec 2026-11-16-admin-panel-design.md §5.2). Mounted only on
// the admin listener (admin/index.ts); the gate is auth.ts' operatorDenial, which the admin plugin's
// own endpoints pass too.

export const adminBase = os.$context<{ headers: Headers }>();

/** An operator signed in with Google Workspace on their own domain, not impersonating. */
export const operatorProcedure = adminBase.use(async ({ context, next }) => {
  const data = await readSession(context.headers);
  const denial = await operatorDenial(data);
  if (!data || denial === "unauthorized") throw new ORPCError("UNAUTHORIZED");
  if (denial) {
    throw new ORPCError("FORBIDDEN", {
      message: denial === "google" ? "Sign in with Google Workspace to use the admin panel." : "Operators only.",
    });
  }
  return next({ context: { user: data.user, session: data.session } });
});
