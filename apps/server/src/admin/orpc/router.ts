import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { BillingProfileZ } from "@confire/db";
import { operatorDenial, readSession } from "../../platform/auth.ts";
import { usageReport } from "../../assistant/usage.ts";
import { actions, ActionsZ, mcpReport } from "../../assistant/actions.ts";
import { listWorkspaces, revokeSession, workspaceDetail } from "../monitor.ts";
import { sapOptionalOf, setSapOptional } from "../../sap/sap-optional.ts";
import { createGrant, openGrants, revokeGrant, setLicense } from "../../license/license.ts";
import {
  annulInvoice, createCorrective, createDraft, deleteDraft, getInvoice, issueInvoice, issuerStatus, listInvoices, mailInvoice, markPaid,
  profileOf, reissueInvoice, resendInvoice, saveIssuer, saveProfile, updateDraft, uploadCertificate,
} from "../../billing/invoices.ts";
import { adminBase, operatorProcedure } from "./base.ts";

// The admin panel's procedures (spec 2026-11-16-admin-panel-design.md §5.3). Account management is the
// admin plugin's own endpoints, which the SPA calls through Better Auth's client.

const IdZ = z.object({ id: z.string() });
const TenantZ = z.object({ tenantId: z.string() });
const BandZ = z.enum(["s", "m", "l"]);
const AddonZ = z.enum(["configurator", "portal", "crm"]);
const text = (max: number) => z.string().max(max);
const IssuerZ = z.object({
  legalName: text(120), nif: text(20), street: text(200), postalCode: text(10), city: text(80), province: text(80),
  iban: text(40), paymentTerms: text(500), tbaiLicense: text(20), developerNif: text(20), softwareName: text(120), softwareVersion: text(20),
});
/** Cents, and only the rates the XML's S1 breakdown can carry (0 % would be an exempt operation). */
const LineZ = z.object({
  description: z.string().trim().min(1).max(250),
  quantity: z.number().finite().refine((q) => q !== 0 && Math.abs(q) < 1e9),
  unitPrice: z.number().int().refine((c) => Math.abs(c) < 1e13),
  vatRate: z.union([z.literal(21), z.literal(10), z.literal(5), z.literal(4)]),
});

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
      return { ...detail, sapOptional: await sapOptionalOf(input.id) };
    }),
    /** A workspace that runs without SAP (CRM spec 2026-11-23 §5.3): no pairing, no B1 pages, no quoting. */
    setSapOptional: operatorProcedure.input(IdZ.extend({ on: z.boolean() })).handler(async ({ input }) => {
      await setSapOptional(input.id, input.on);
      return { sapOptional: input.on };
    }),
    /** The workspace's own AI usage report (its /usage page), for any workspace. */
    usage: operatorProcedure.input(IdZ).handler(({ input }) => usageReport(input.id)),
    /** Its MCP view and its AI action log, as the workspace's admins see them. */
    mcpUsage: operatorProcedure.input(IdZ).handler(({ input }) => mcpReport(input.id)),
    actions: operatorProcedure.input(IdZ.merge(ActionsZ)).handler(({ input }) => actions(input.id, input.source, input.before)),
  },
  /** A workspace's license (licensing spec 2026-12-03 §5.6); `workspaces.get` reads it back. */
  licenses: {
    set: operatorProcedure.input(IdZ.extend({ demoWithout: z.array(AddonZ).optional(),
      band: BandZ.optional(), active: z.boolean().optional(), demo: z.boolean().optional(),
      configurator: z.boolean().optional(), portal: z.boolean().optional(), crm: z.boolean().optional(), sales: z.boolean().optional(),
      aiCeilingUsd: z.number().positive().max(100_000).nullable().optional(), clearDemoRequest: AddonZ.optional(),
    })).handler(({ input: { id, ...patch }, context }) => setLicense(id, patch, context.user.id)),
  },
  /** Allow a new workspace (§5.5): a grant per email, open until a workspace uses it. */
  grants: {
    list: operatorProcedure.handler(() => openGrants()),
    create: operatorProcedure.input(z.object({ email: z.email(), band: BandZ, demo: z.boolean(), configurator: z.boolean(), portal: z.boolean(), crm: z.boolean(), demoWithout: z.array(AddonZ).default([]) }))
      .handler(({ input, context }) => createGrant(input, context.user.id)),
    revoke: operatorProcedure.input(IdZ).handler(async ({ input }) => { await revokeGrant(input.id); return { revoked: true }; }),
  },
  /** Billing (spec §5.4–§5.5): Confire's issuer settings and each workspace's billing details. */
  billing: {
    issuer: operatorProcedure.handler(() => issuerStatus()),
    saveIssuer: operatorProcedure.input(IssuerZ).handler(async ({ input }) => { await saveIssuer(input); return issuerStatus(); }),
    /** The .p12/.pfx as base64 (a few KB; under the RPC body cap) and its password. */
    uploadCertificate: operatorProcedure.input(z.object({ p12: z.string().max(1_000_000), password: z.string().max(200) }))
      .handler(({ input }) => uploadCertificate(Buffer.from(input.p12, "base64"), input.password)),
    profile: operatorProcedure.input(TenantZ).handler(({ input }) => profileOf(input.tenantId)),
    saveProfile: operatorProcedure.input(TenantZ.extend({ profile: BillingProfileZ }))
      .handler(({ input, context }) => saveProfile(input.tenantId, input.profile, context.user.id)),
  },
  invoices: {
    list: operatorProcedure.input(TenantZ).handler(({ input }) => listInvoices(input.tenantId, { tenantView: false })),
    get: operatorProcedure.input(IdZ).handler(({ input }) => getInvoice(input.id)),
    create: operatorProcedure.input(TenantZ).handler(({ input, context }) => createDraft(input.tenantId, context.user.id)),
    update: operatorProcedure.input(IdZ.extend({
      lines: z.array(LineZ).max(1000).optional(), dueDate: z.iso.date().optional(),
      correctiveCode: z.enum(["R1", "R2", "R3", "R4", "R5"]).optional(),
    })).handler(({ input: { id, ...patch } }) => updateDraft(id, patch)),
    remove: operatorProcedure.input(IdZ).handler(async ({ input }) => { await deleteDraft(input.id); return { removed: true }; }),
    issue: operatorProcedure.input(IdZ).handler(({ input, context }) => issueInvoice(input.id, context.user.id)),
    resend: operatorProcedure.input(IdZ).handler(({ input }) => resendInvoice(input.id)),
    reissue: operatorProcedure.input(IdZ).handler(({ input }) => reissueInvoice(input.id)),
    mail: operatorProcedure.input(IdZ).handler(({ input }) => mailInvoice(input.id)),
    markPaid: operatorProcedure.input(IdZ.extend({ paidAt: z.iso.date().nullable() })).handler(({ input }) => markPaid(input.id, input.paidAt)),
    corrective: operatorProcedure.input(IdZ).handler(({ input, context }) => createCorrective(input.id, context.user.id)),
    annul: operatorProcedure.input(IdZ).handler(({ input }) => annulInvoice(input.id)),
  },
  sessions: {
    revoke: operatorProcedure.input(IdZ).handler(async ({ input }) => ({ revoked: await revokeSession(input.id) })),
  },
};

export type AdminRouter = typeof adminRouter;
