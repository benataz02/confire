import { expect, test } from "bun:test";
import { nifValid, profileProblems, type BillingProfileInput } from "@confire/db";

// The tenant's billing details (admin-panel spec §5.4): validated at the boundary, check character included.

test("nifValid: DNI, NIE and CIF with their check characters", () => {
  for (const ok of ["12345678Z", "X1234567L", "Y1234567X", "B12345674", "A58818501", "P2000000F", "b12345674", " 12345678z "]) expect(nifValid(ok)).toBe(true);
  for (const bad of ["12345678A", "X1234567A", "B12345675", "P2000000G", "B1234567", "", "123456789", "Z12345678"]) expect(nifValid(bad)).toBe(false);
});

const good: BillingProfileInput = {
  legalName: "Norvia Conveyors S.L.", nif: "B12345674", street: "Calle Mayor 1", postalCode: "20001",
  city: "Donostia", province: "Gipuzkoa", email: "facturas@norvia.example",
};

test("profileProblems: none for a complete profile; each bad field named", () => {
  expect(profileProblems(good)).toEqual({});
  expect(profileProblems({ ...good, legalName: " ", nif: "B12345675", postalCode: "2000", email: "nope" }))
    .toEqual({ legalName: "required", nif: "nif", postalCode: "postalCode", email: "email" });
  expect(profileProblems({ ...good, city: "" })).toEqual({ city: "required" });
});
