import { portalMemberProcedure } from "./base.ts";
import {
  CreateInputZ, GetStateInputZ, IdInputZ, ListInputZ, SetActiveInputZ, SetStateInputZ, UpdateInputZ, views,
  type ViewCtx,
} from "../../views/ui-views.ts";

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
