import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { operatorDenial } from "../../auth.ts";
import { usageReport } from "../../assistant/usage.ts";
import { listWorkspaces, revokeSession, workspaceDetail } from "../monitor.ts";
import { adminBase, operatorProcedure, readSession } from "./base.ts";

// The admin panel's procedures (spec 2026-11-16-admin-panel-design.md §5.3). Account management is the
// admin plugin's own endpoints, which the SPA calls through Better Auth's client.

const IdZ = z.object({ id: z.string() });

export const adminRouter = {
  /** Who is at the panel, and if they may not use it, why: `google` = an operator's session that did
   *  not come from Google Workspace (the SPA tells them to sign in that way); `impersonating` = the
   *  operator is still signed in as someone (`as`), wherever Sign in as left them — the panel is their
   *  way back (stop-impersonating restores their own session). */
  me: adminBase.handler(async ({ context }) => {
    const data = await readSession(context.headers);
    if (data?.session.impersonatedBy) return { user: null, denial: "impersonating" as const, as: data.user.name };
    const denial = await operatorDenial(data);
    if (!data || denial === "unauthorized") throw new ORPCError("UNAUTHORIZED");
    const { id, name, email, image } = data.user;
    return { user: denial ? null : { id, name, email, image: image ?? null }, denial };
  }),
  workspaces: {
    list: operatorProcedure.handler(() => listWorkspaces()),
    get: operatorProcedure.input(IdZ).handler(async ({ input }) => {
      const detail = await workspaceDetail(input.id);
      if (!detail) throw new ORPCError("NOT_FOUND");
      return detail;
    }),
    /** The workspace's own AI usage report (its /usage page), for any workspace. */
    usage: operatorProcedure.input(IdZ).handler(({ input }) => usageReport(input.id)),
  },
  sessions: {
    revoke: operatorProcedure.input(IdZ).handler(async ({ input }) => ({ revoked: await revokeSession(input.id) })),
  },
};

export type AdminRouter = typeof adminRouter;
