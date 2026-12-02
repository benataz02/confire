import { expect, test } from "bun:test";
import { isMany, manyOutcome } from "./many-outcome.ts";

const t = (k: string, ...a: string[]) => `${k}(${a.join("|")})`;

test("a bulk outcome groups failures by reason and stays short however many failed", () => {
  const failed = Array.from({ length: 200 }, (_, i) => ({ key: `A${i}`, code: "BAD_REQUEST", message: "Invalid value for property 'U_B' because it is a long SAP message" }));
  const text = manyOutcome({ written: { entity: "Items", count: 0 }, failed }, 200, t);
  expect(text.length).toBeLessThan(2000);
  expect(text).toStartWith("ASSISTANT_B1_POSTED_MANY(0|200|Items). ASSISTANT_B1_FAILED_MANY(200|");
  expect(text.match(/Invalid value/g)).toHaveLength(1);
  expect(text).toContain("A0, A1");
  expect(text).toContain("+190");
});

test("a clean bulk outcome is one line", () => {
  expect(manyOutcome({ written: { entity: "Items", count: 3 }, failed: [] }, 3, t)).toBe("ASSISTANT_B1_POSTED_MANY(3|3|Items)");
});

test("b1_write's many-record answers go to the bulk card; one record's to B1WriteCard", () => {
  expect(isMany({ proposal: { op: "updateMany" } })).toBe(true);
  expect(isMany({ written: { entity: "Items", count: 2 }, failed: [] })).toBe(true);
  expect(isMany({ unchanged: 3, note: "Nothing to change" })).toBe(true);
  expect(isMany({ proposal: { op: "update" } })).toBe(false);
  expect(isMany({ written: { entity: "Orders", key: 5 }, row: {} })).toBe(false);
  expect(isMany(null)).toBe(false);
});
