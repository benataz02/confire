import { expect, test } from "bun:test";
import { money } from "./money.ts";
import { numberFormat } from "./format.ts";

test("no currency renders a plain number, not an invented symbol", () => {
  const out = money(1234.5);
  expect(out).not.toContain("€");
  expect(out).toContain("1");
});

test("a currency renders as one", () => {
  expect(money(1234.5, "EUR")).toMatch(/1.?234/);
  expect(money(1234.5, "EUR")).not.toBe("1234.50 EUR");
});

test("a code B1 has but ISO 4217 does not must not throw the page away", () => {
  expect(() => money(10, "NOTACODE")).not.toThrow();
  expect(money(10, "NOTACODE")).toBe("10.00 NOTACODE");
});

test("always two decimals, whatever the currency's own digit count is", () => {
  // JPY is a 0-decimal currency and KWD a 3-decimal one; both must still read as 2 here.
  expect(money(1234.5, "EUR")).toMatch(/50$/);
  expect(money(1234.5, "JPY")).toMatch(/50$/);
  expect(money(1234.5678, "KWD")).toMatch(/57$/);
  expect(money(1234.5)).toMatch(/50$/);
});

test("compact money keeps its currency, and an unknown code goes after the figure", () => {
  const eur = money(1_234_567, "EUR", { compact: true });
  expect(eur).toMatch(/1[.,]2\s?M/);
  expect(eur).toContain("€");
  expect(money(1_234_567, "NOTACODE", { compact: true })).toEndWith(" NOTACODE");
});

test("one formatter per locale and options, and never one locale's or currency's for another", () => {
  const eur = { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
  expect(numberFormat("es-ES", eur)).toBe(numberFormat("es-ES", { ...eur }));
  expect(numberFormat("es-ES", eur).format(1234.5)).not.toBe(numberFormat("en-US", eur).format(1234.5));
  expect(numberFormat("en-US", eur).format(1)).not.toBe(numberFormat("en-US", { ...eur, currency: "USD" }).format(1));
});
