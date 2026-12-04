import { expect, test } from "bun:test";
import { datePattern, formatDate, formatDateTime, formatNumber, localeTag, parseIsoDate, timePattern } from "./format.ts";
import { firstDayOfWeek } from "../regional-boot.ts";

test("the region decides the tag; without one the browser's region stays when its language agrees", () => {
  expect(localeTag("en", "en-GB")).toBe("en-GB");
  expect(localeTag("en", "es-ES")).toBe("en");
  expect(localeTag("en", "es-ES", "ES")).toBe("en-ES");
  expect(localeTag("es", "es-ES", undefined, "h12")).toBe("es-ES-u-hc-h12");
  expect(localeTag("eu", undefined, "ES", "h23")).toBe("eu-ES-u-hc-h23");
});

test("the UI5 pickers get the region's own date and time pattern", () => {
  expect(["en-US", "en-ES", "de-DE", "eu-ES", "es-ES"].map((l) => datePattern(l)))
    .toEqual(["M/d/yyyy", "dd/MM/yyyy", "d.M.yyyy", "yyyy/M/d", "d/M/yyyy"]);
  expect(["en-US", "en-ES", "es-ES", "es-ES-u-hc-h12"].map((l) => timePattern(l)))
    .toEqual(["h:mm a", "HH:mm", "H:mm", "h:mm a"]);
});

test("the calendar starts where the region's week does", () => {
  expect(firstDayOfWeek("en-US")).toBe(0);
  expect(firstDayOfWeek("es-ES")).toBe(1);
  expect(firstDayOfWeek("en-ES")).toBe(1);
});

test("numbers come in three named styles", () => {
  expect(formatNumber(1234.5)).toMatch(/1.?234.5/);
  expect(formatNumber(1_234_567, "compact")).toMatch(/1[.,]2\s?M/);
  expect(formatNumber(0.314, "percent")).toMatch(/31[.,]4\s?%/);
});

test("a missing or garbage date draws nothing, never 'Invalid Date'", () => {
  expect(formatDate(null)).toBe("");
  expect(formatDate("")).toBe("");
  expect(formatDate("not a date")).toBe("");
  expect(formatDateTime(undefined)).toBe("");
});

test("a B1 day-only value keeps its local day", () => {
  expect(formatDate(parseIsoDate("2026-12-31T00:00:00Z"))).toContain("31");
});

test("the presets show what their names say", () => {
  const eve = new Date(2026, 11, 31);
  expect(formatDate(eve, "dayMonth")).toContain("31");
  expect(formatDate(eve, "dayMonth")).not.toContain("2026");
  expect(formatDate(eve, "dayMonthYear")).toContain("2026");
  expect(formatDateTime(new Date(2026, 11, 31, 15, 5))).toContain("31");
  expect(formatDateTime(new Date(2026, 11, 31, 15, 5))).toContain("05");
});
