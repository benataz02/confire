import { expect, test } from "bun:test";
import { PreferencesZ } from "./preferences.ts";

test("a full set and an empty one are both valid", () => {
  expect(PreferencesZ.parse({ language: "es", region: "ES", hourCycle: "h23", theme: "sap_horizon_dark" }))
    .toEqual({ language: "es", region: "ES", hourCycle: "h23", theme: "sap_horizon_dark" });
  expect(PreferencesZ.parse({})).toEqual({});
});

test("anything else is refused", () => {
  for (const bad of [{ region: "XX" }, { language: "fr" }, { hourCycle: "h24" }, { theme: "sap_belize" }, { density: "compact" }, "es", null])
    expect(PreferencesZ.safeParse(bad).success).toBe(false);
});
