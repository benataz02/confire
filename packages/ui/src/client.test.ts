import { expect, test } from "bun:test";
import { ORPCError } from "@orpc/client";
import { createQueryClient } from "./client.ts";

test("a query retries three times, a signed-out one never", () => {
  const retry = createQueryClient().getDefaultOptions().queries!.retry as (n: number, err: unknown) => boolean;
  expect([0, 1, 2, 3].map((n) => retry(n, new Error("down")))).toEqual([true, true, true, false]);
  expect(retry(0, new ORPCError("UNAUTHORIZED"))).toBe(false);
  expect(retry(0, new ORPCError("FORBIDDEN"))).toBe(true);
});
