import { expect, test } from "bun:test";
import { lifecycleOf } from "@confire/db/lifecycle";
import { stepIcon, stepLabel, stepOptions } from "./stepView.ts";

const t = (k: string) => ({ UI_STEP_IN_REVIEW: "In review" })[k] ?? k;

// An old custom step's key (left in a `moved` event's history when the configurable pipelines went) draws
// as stored, with a neutral icon, rather than failing the timeline.
test("an unknown step reads as its key, with the staff-step icon", () => {
  expect(stepLabel({ key: "s_yk5vus" }, t)).toBe("s_yk5vus");
  expect(stepIcon({ key: "s_yk5vus" })).toBe("inspection");
});

test("a known step: its words and its document's icon", () => {
  expect(stepLabel({ key: "in_review" }, t)).toBe("In review");
  const quoted = lifecycleOf(true, { beas: false }).steps.find((s) => s.key === "quoted")!;
  expect(stepIcon(quoted)).toBe("sales-quote");
});

test("stepOptions: each key once, in order", () =>
  expect(stepOptions([{ key: "draft" }, { key: "in_review" }, { key: "draft" }], t).map((o) => o.value)).toEqual(["draft", "in_review"]));
