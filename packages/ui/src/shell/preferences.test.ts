import { expect, test } from "bun:test";
import { differs, parsePreferences, shouldReload } from "./preferences.ts";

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

test("a cache that did not take the server value never reloads: no loop", () => {
  expect(shouldReload({ region: "ES" }, {})).toBe(false);
  expect(shouldReload({ region: "ES" }, { region: "ES" })).toBe(true);
});
