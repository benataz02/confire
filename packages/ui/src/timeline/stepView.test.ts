import { expect, test } from "bun:test";
import { LIFECYCLE, lifecycleOf } from "@confire/db/lifecycle";
import { stepCountLabel, stepIcon, stepLabel, stepOptions } from "./stepView.ts";

const t = (k: string) => ({ UI_STEP_PRIVATE: "Draft", UI_STEP_PRIVATE_PLURAL: "Drafts", UI_STEP_QUOTED: "Quoted" })[k] ?? k;

// An old step's key (left in a `moved` event's history) draws as stored, with a neutral icon, rather than failing
// the timeline.
test("an unknown step reads as its key, with the staff-step icon", () => {
  expect(stepLabel({ key: "retired_step" }, t)).toBe("retired_step");
  expect(stepIcon({ key: "retired_step" })).toBe("inspection");
});

test("a known step: its words and its document's icon", () => {
  expect(stepLabel({ key: "private" }, t)).toBe("Draft");
  const quoted = lifecycleOf({ beas: false }).steps.find((s) => s.key === "quoted")!;
  expect(stepIcon(quoted)).toBe("sales-quote");
});

test("every step of the one lifecycle has its own icon", () => {
  const icons = LIFECYCLE.map((s) => stepIcon(s));
  expect(icons).not.toContain("inspection");
  expect(new Set(icons).size).toBe(icons.length);
  expect(stepIcon({ key: "private" })).toBe("edit");
  expect(stepIcon({ key: "declined" })).toBe("decline");
});

test("a board column's count: the plural when the language has one", () => {
  expect(stepCountLabel({ key: "private" }, 3, t)).toBe("3 Drafts");
  expect(stepCountLabel({ key: "quoted" }, 3, t)).toBe("3 Quoted");
});

test("stepOptions: each key once, in order", () =>
  expect(stepOptions([{ key: "private" }, { key: "quoted" }, { key: "private" }], t).map((o) => o.value)).toEqual(["private", "quoted"]));
