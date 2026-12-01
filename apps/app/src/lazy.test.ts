import { expect, test } from "bun:test";
import { orFallback } from "./lazy.ts";

test("a chunk that fails to load gives the fallback instead of an error", async () => {
  const fallback = () => null;
  expect(await orFallback(() => Promise.reject(new Error("404 after a deploy")), fallback)()).toEqual({ default: fallback });
});

test("a chunk that loads is passed through", async () => {
  const panel = () => null;
  expect(await orFallback(async () => ({ default: panel }), () => null)()).toEqual({ default: panel });
});
