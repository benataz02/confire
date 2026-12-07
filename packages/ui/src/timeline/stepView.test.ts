import { expect, test } from "bun:test";
import { LIFECYCLE, lifecycleOf } from "@confire/db/lifecycle";
import { stepCountLabel, stepIcon, stepLabel, stepOptions } from "./stepView.ts";

const t = (k: string) => ({ UI_STEP_DRAFT: "Draft", UI_STEP_DRAFT_PLURAL: "Drafts", UI_STEP_QUOTED: "Quoted" })[k] ?? k;

// An old step's key (left in a `moved` event's history: `submitted`, `in_review`, `lost`) draws as stored, with
// a neutral icon, rather than failing the timeline.
test("an unknown step reads as its key, with the staff-step icon", () => {
  expect(stepLabel({ key: "in_review" }, t)).toBe("in_review");
  expect(stepIcon({ key: "in_review" })).toBe("inspection");
});

test("a known step: its words and its document's icon", () => {
  expect(stepLabel({ key: "draft" }, t)).toBe("Draft");
  const quoted = lifecycleOf({ beas: false }).steps.find((s) => s.key === "quoted")!;
  expect(stepIcon(quoted)).toBe("sales-quote");
});

test("every step of the one lifecycle has its own icon", () => {
  const icons = LIFECYCLE.map((s) => stepIcon(s));
  expect(icons).not.toContain("inspection");
  expect(new Set(icons).size).toBe(icons.length);
  expect(stepIcon({ key: "draft" })).toBe("edit");
  expect(stepIcon({ key: "declined" })).toBe("decline");
});

test("a board column's count: the plural when the language has one", () => {
  expect(stepCountLabel({ key: "draft" }, 3, t)).toBe("3 Drafts");
  expect(stepCountLabel({ key: "quoted" }, 3, t)).toBe("3 Quoted");
});

test("stepOptions: each key once, in order", () =>
  expect(stepOptions([{ key: "draft" }, { key: "quoted" }, { key: "draft" }], t).map((o) => o.value)).toEqual(["draft", "quoted"]));
