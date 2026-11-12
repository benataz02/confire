import { expect, test } from "bun:test";
import { SOLUTIONS } from "../src/solutions.ts";
import { SHOTS } from "./shots.ts";

test("every solution has its main shot and names are unique", () => {
  const names = SHOTS.map((s) => s.name);
  expect(new Set(names).size).toBe(names.length);
  for (const s of SOLUTIONS) if (s !== "security") expect(names).toContain(s);
  expect(names).toContain("security-1");
  for (const n of names) expect(n).toMatch(/^[a-z-]+(-[123])?$/);
});
