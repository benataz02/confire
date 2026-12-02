// The outcome of a bulk SAP write as the user's next message (B1WriteManyCard): how many posted, and the
// failures grouped by reason — 200 identical SAP refusals are one reason, not 200 lines past the chat's
// message limit.

export type ManyPosted = { written: { entity: string; count: number }; failed: { key: unknown; code: string; message: string }[] };

/** b1_write's answer for many records (B1WriteManyCard): a bulk proposal, its outcome, or nothing to change. */
export const isMany = (out: unknown): boolean => {
  const o = out as { proposal?: { op?: string }; written?: object; unchanged?: unknown } | null;
  return !!o && (o.proposal?.op === "updateMany" || (!!o.written && "count" in o.written) || typeof o.unchanged === "number");
};

const MAX = 1500;
const KEYS = 10;
const keyText = (k: unknown) => (typeof k === "object" ? JSON.stringify(k) : String(k));

export function manyOutcome(r: ManyPosted, total: number, t: (k: string, ...a: string[]) => string): string {
  const done = t("ASSISTANT_B1_POSTED_MANY", String(r.written.count), String(total), r.written.entity);
  if (!r.failed.length) return done;
  const byReason = new Map<string, string[]>();
  for (const f of r.failed) byReason.set(f.message, [...(byReason.get(f.message) ?? []), keyText(f.key)]);
  const reasons = [...byReason].map(([why, keys]) =>
    `${keys.slice(0, KEYS).join(", ")}${keys.length > KEYS ? `, … +${keys.length - KEYS}` : ""} (${why})`);
  const text = `${done}. ${t("ASSISTANT_B1_FAILED_MANY", String(r.failed.length), reasons.join("; "))}`;
  return text.length > MAX ? `${text.slice(0, MAX - 1)}…` : text;
}
