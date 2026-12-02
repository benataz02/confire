import { z } from "zod";
import { base, sessionProcedure } from "../orpc/base.ts";
import { acceptStaffInvitation, staffInvitation, staffInvitee } from "./staff-invitations.tsx";

// The staff invitation link, `app.<domain>/<slug>/accept/<id>` (staff-invitations.tsx): the invitee has
// no membership yet, so nothing here is userProcedure — the invitation id names the workspace.
export const invitationsRouter = {
  invitee: base.input(z.object({ id: z.uuid() })).handler(({ input }) => staffInvitee(input.id)),

  /** The accept page: whose workspace, which role, from whom. */
  get: sessionProcedure.input(z.object({ id: z.uuid() })).handler(async ({ input, context }) => {
    const inv = await staffInvitation(input.id, context.user);
    return { id: inv.id, role: inv.role, workspace: inv.workspace, inviterName: inv.inviterName };
  }),

  accept: sessionProcedure.input(z.object({ id: z.uuid() }))
    .handler(({ input, context }) => acceptStaffInvitation(input.id, context.user)),
};
