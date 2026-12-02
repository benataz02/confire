import { expect, test } from "bun:test";
import { rpcSeconds } from "./serve.ts";

test("a bulk post gets Bun's longest wait; a report's live run two minutes; anything else 75 s", () => {
  expect(rpcSeconds("/rpc/b1/postMany")).toBe(255);
  expect(rpcSeconds("/rpc/reports/run")).toBe(120);
  expect(rpcSeconds("/rpc/b1/post")).toBe(75);
});
