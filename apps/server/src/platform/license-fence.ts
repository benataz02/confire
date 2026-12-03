import { ORPCError } from "@orpc/server";
import { allows, licenseOf, type Effective, type LicenseNeed } from "@confire/db/license";
import { t } from "./i18n/index.ts";

// The license refusal (licensing spec 2026-12-03 §5.2), one shape for every door: the builders in
// orpc/base.ts and the doors outside the procedures (assertLicense).

const MESSAGE = { active: "LICENSE_ACTIVE", configurator: "LICENSE_CONFIGURATOR", portal: "LICENSE_PORTAL", crm: "LICENSE_CRM", requests: "LICENSE_REQUESTS" } as const;

export function licenseError(need: LicenseNeed): ORPCError<"FORBIDDEN", { license: LicenseNeed }> {
  return new ORPCError("FORBIDDEN", { message: t(MESSAGE[need]), data: { license: need } });
}

/** For a door outside the procedures: reads the license and throws licenseError unless it allows `need`. */
export async function assertLicense(tenantId: string, need: LicenseNeed): Promise<Effective> {
  const { effective } = await licenseOf(tenantId);
  if (!allows(effective, need)) throw licenseError(need);
  return effective;
}
