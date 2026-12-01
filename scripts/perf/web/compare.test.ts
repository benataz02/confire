import { expect, test } from "bun:test";
import { verdict } from "./compare.ts";

const m = (runs: number[]) => {
  const s = [...runs].sort((a, b) => a - b);
  const value = s[s.length >> 1]!;
  return { value, runs, spread: (s.at(-1)! - s[0]!) / value };
};

test("a det count that moves by one is better or worse", () => {
  expect(verdict("web.home.ui5_elements", m([232, 232, 232]), m([231]))).toBe("better");
  expect(verdict("web.home.ui5_elements", m([232, 232, 232]), m([233]))).toBe("worse");
  expect(verdict("web.home.ui5_elements", m([232, 232, 232]), m([232]))).toBe("same");
});

test("a det value inside the baseline's own range is noise", () => {
  expect(verdict("web.home.requests", m([187, 189, 190]), m([188]))).toBe("noise");
});

test("a 4% heap gain with a 1% spread is noise", () => {
  expect(verdict("web.home.js_heap_mb", m([99.5, 100, 100.5]), m([96]))).toBe("noise");
});

test("a 12% heap gain with a 2% spread is better", () => {
  expect(verdict("web.home.js_heap_mb", m([99, 100, 101]), m([88]))).toBe("better");
});

test("a timing whose baseline spread is over 15% is unreliable", () => {
  expect(verdict("web.home.lcp_ms", m([800, 900, 980]), m([500]))).toBe("unreliable");
});
