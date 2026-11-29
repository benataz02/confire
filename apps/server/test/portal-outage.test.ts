import { expect, test } from "bun:test";
import { ORPCError } from "@orpc/server";
import { hideOutage } from "../src/portal/orpc/base.ts";

test("a customer sees an outage's plain words, never the agent's or the tunnel's text", () => {
  const raw = new ORPCError("BAD_GATEWAY", { message: "Agent error 530: Cloudflare Tunnel error" });
  const shown = hideOutage(raw) as ORPCError<string, unknown>;
  expect(shown.code).toBe("BAD_GATEWAY");
  expect(shown.message).toBe("SAP could not be reached");
  expect(shown.cause).toBe(raw);
  const down = hideOutage(new ORPCError("SERVICE_UNAVAILABLE", { message: "Agent unreachable at https://x.confire.app: fetch failed" }));
  expect((down as Error).message).not.toContain("Agent");
});

test("an answer that is not an outage keeps its message", () => {
  const e = new ORPCError("NOT_FOUND", { message: "No such project" });
  expect(hideOutage(e)).toBe(e);
});
