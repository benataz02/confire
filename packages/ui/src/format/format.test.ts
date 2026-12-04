import { expect, test } from "bun:test";
import { datePattern, localeTag, timePattern } from "./format.ts";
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
