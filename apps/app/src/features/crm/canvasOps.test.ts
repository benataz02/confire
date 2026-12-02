import { expect, test } from "bun:test";
import { SEEDED_STEPS } from "@confire/db/crm";
import { addStep, dropBefore, patchStep, shiftStep } from "./canvasOps.ts";

const keys = (s: { key: string }[]) => s.map((x) => x.key).join(" ");

test("the canvas keeps the chain first and every move inside its group", () => {
  const steps = [...SEEDED_STEPS];
  expect(keys(steps)).toBe("demo_booked demo_held offer_sent won lost");

  const added = addStep(steps, "demo_held", "open", "Pilot");
  expect(keys(added.steps)).toBe(`demo_booked demo_held ${added.key} offer_sent won lost`);
  expect(keys(addStep(steps, null, "open", "First").steps).split(" ")[0]).toBe("s6");
  expect(keys(addStep(steps, "demo_booked", "lost", "No budget").steps)).toBe("demo_booked demo_held offer_sent won lost s6");

  expect(keys(shiftStep(steps, "demo_held", -1))).toBe("demo_held demo_booked offer_sent won lost");
  expect(keys(shiftStep(steps, "won", 1))).toBe(keys(steps)); // the chain's end: the lost row is another group
  expect(keys(dropBefore(steps, "offer_sent", "demo_booked"))).toBe("offer_sent demo_booked demo_held won lost");
  expect(keys(dropBefore(steps, "lost", "demo_booked"))).toBe(keys(steps)); // across groups: no

  // Turning a step lost sends it to the lost row; open drops the key.
  const lostNow = patchStep(steps, "demo_held", { outcome: "lost" });
  expect(keys(lostNow)).toBe("demo_booked offer_sent won lost demo_held");
  expect(patchStep(lostNow, "demo_held", { outcome: "open" }).find((s) => s.key === "demo_held")).toEqual({ key: "demo_held", stallDays: 50 });
  expect(patchStep(steps, "demo_held", { stallDays: undefined }).find((s) => s.key === "demo_held")).toEqual({ key: "demo_held" });
});
