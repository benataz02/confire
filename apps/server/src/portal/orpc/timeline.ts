import { z } from "zod";
import { portalMemberProcedure, requirePortalConfigurator } from "./base.ts";
import { addComment, type Actor } from "../../lifecycle/lifecycle.ts";
import { projectDocuments, timelineEvents } from "../../configurator/config-timeline.ts";
import {
  CreateInputZ, GetStateInputZ, IdInputZ, ListInputZ, SetActiveInputZ, SetStateInputZ, UpdateInputZ, views,
  type ViewCtx,
} from "../../views/ui-views.ts";

// A project's timeline, client side (spec §8): external events only — the SQL filter in
// timelineEvents is the fence — and the SAP documents whose CardCode is the company's. Every seat
// may comment, viewers included; a client's comment is always external.

const actorOf = (c: { user: { id: string }; cardCode: string }): Actor =>
  ({ userId: c.user.id, side: "external", cardCode: c.cardCode });
const ProjectZ = z.object({ configId: z.uuid() });

// The timeline is the project's: the supplier's Configurator license gates it (the saved views stay open).
const timelineProcedure = portalMemberProcedure.use(requirePortalConfigurator);

export const timelineRouter = {
  list: timelineProcedure.input(ProjectZ).handler(({ input, context }) =>
    timelineEvents(context.tenantId, input.configId, actorOf(context))),

  documents: timelineProcedure.input(ProjectZ).handler(({ input, context }) =>
    projectDocuments(context.tenantId, input.configId, actorOf(context))),

  comment: timelineProcedure
    .input(z.object({ configId: z.uuid(), note: z.string().trim().min(1).max(4000) }))
    .handler(async ({ input, context }) => ({
      id: await addComment(context.tenantId, input.configId, actorOf(context), input.note, false),
    })),
};

/** Personal views only (spec §9): a portal user never sees or publishes a shared view — a company
 *  owner is not a tenant admin. Same rules module as the internal app. */
const ctxOf = (c: { tenantId: string; user: { id: string } }): ViewCtx =>
  ({ tenantId: c.tenantId, userId: c.user.id, isAdmin: false, shared: false });

export const viewsRouter = {
  list: portalMemberProcedure.input(ListInputZ).handler(({ input, context }) => views.list(ctxOf(context), input)),
  create: portalMemberProcedure.input(CreateInputZ).handler(({ input, context }) => views.create(ctxOf(context), input)),
  update: portalMemberProcedure.input(UpdateInputZ).handler(({ input, context }) => views.update(ctxOf(context), input)),
  remove: portalMemberProcedure.input(IdInputZ).handler(({ input, context }) => views.remove(ctxOf(context), input)),
  setActive: portalMemberProcedure.input(SetActiveInputZ).handler(({ input, context }) => views.setActive(ctxOf(context), input)),
  getState: portalMemberProcedure.input(GetStateInputZ).handler(({ input, context }) => views.getState(ctxOf(context), input)),
  setState: portalMemberProcedure.input(SetStateInputZ).handler(({ input, context }) => views.setState(ctxOf(context), input)),
};
