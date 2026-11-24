import { expect, test } from "bun:test";
import { SEEDED_PIPELINES, type PipelineStep } from "@confire/db/pipeline";
import { layoutOf } from "./layout.ts";

// The canvas's geometry (pipelines spec §5.7): computed from the step list, nothing stored.
const REQUESTS = SEEDED_PIPELINES.requests.steps as PipelineStep[];

test("Requests with Beas: the main chain in order, Declined in the lost row, reclamation joining Delivered and Invoiced", () => {
  const l = layoutOf(REQUESTS, true);
  expect(l.main.map((n) => n.key)).toEqual(["draft", "submitted", "in_review", "quoted", "accepted", "ordered", "in_production", "delivered", "invoiced"]);
  expect(l.main.map((n) => n.col)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  expect(l.lost).toEqual([{ key: "declined", col: 0, dimmed: false }]);
  expect(l.reclamation).toEqual({ key: "reclamation", col: 7.5, joins: ["delivered", "invoiced"], dimmed: false });
  expect(l.main.every((n) => !n.dimmed)).toBe(true);
});

test("without Beas: the Beas nodes keep their place, dimmed", () => {
  const l = layoutOf(REQUESTS, false);
  expect(l.main.map((n) => n.col)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  expect(l.main.filter((n) => n.dimmed).map((n) => n.key)).toEqual(["in_production"]);
  expect(l.reclamation?.dimmed).toBe(true);
});

test("reclamation joins what the pipeline has of Delivered and Invoiced, else its order", () => {
  const steps: PipelineStep[] = [{ key: "draft" }, { key: "quoted", fixed: "quoted" }, { key: "ordered", fixed: "ordered" }, { key: "reclamation", fixed: "reclamation" }];
  expect(layoutOf(steps, true).reclamation).toEqual({ key: "reclamation", col: 2, joins: ["ordered"], dimmed: false });
  expect(layoutOf(steps.slice(0, 3), true).reclamation).toBeNull();
});

test("the + menu offers the fixed steps catalog order allows there, the Beas ones only with Beas", async () => {
  const { fixedAt, insertAt, nudge } = await import("./edit.ts");
  const quotes: PipelineStep[] = [{ key: "draft", turn: "staff" }, { key: "quoted", fixed: "quoted" }, { key: "delivered", fixed: "delivered" }];
  expect(fixedAt(quotes, 0, true)).toEqual([]);
  expect(fixedAt(quotes, 2, true)).toEqual(["ordered", "in_production"]);
  expect(fixedAt(quotes, 2, false)).toEqual(["ordered"]);
  expect(fixedAt(quotes, 3, true)).toEqual(["invoiced", "reclamation"]);
  const { steps, key } = insertAt(quotes, 1, { kind: "lost" }, "Lost");
  expect(steps[1]).toEqual({ key, label: "Lost", turn: "staff", outcome: "lost" });
  expect(nudge(steps, key, -1)).toBeNull(); // a lost step may not go first: configurations would be born finished
  expect(nudge(quotes, "quoted", 1)).toBeNull(); // fixed steps never move
});
