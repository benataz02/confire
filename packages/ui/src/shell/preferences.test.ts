import { expect, test } from "bun:test";
import { differs, markSaved, parsePreferences, shouldReload, startingPreferences } from "./preferences.ts";

test("a server value this client cannot read counts as none saved", () => {
  expect(parsePreferences({ region: "ZZ" })).toBeNull();
  expect(parsePreferences(null)).toBeNull();
  expect(parsePreferences("es")).toBeNull();
  expect(parsePreferences({ region: "ES", theme: "sap_fiori_3" })).toEqual({ region: "ES", theme: "sap_fiori_3" });
});

test("a key set on one side only is a difference", () => {
  expect(differs({ region: "ES" }, {})).toBe(true);
  expect(differs({}, { region: "ES" })).toBe(true);
  expect(differs({ theme: "sap_fiori_3" }, { theme: "sap_fiori_3" })).toBe(false);
});

test("after a Save that did not reload, the dialog reopens on what was saved, not the stale me", () => {
  expect(startingPreferences({ theme: "sap_fiori_3" })).toEqual({ theme: "sap_fiori_3" });
  markSaved({ theme: "sap_horizon_dark" });
  expect(startingPreferences({ theme: "sap_fiori_3" })).toEqual({ theme: "sap_horizon_dark" });
});

test("a cache that did not take the server value never reloads: no loop", () => {
  expect(shouldReload({ region: "ES" }, {})).toBe(false);
  expect(shouldReload({ region: "ES" }, { region: "ES" })).toBe(true);
});
