import type { ConfigView } from "../configurator/useConfigProcess.ts";

// Quick replies under the last answer (Joule: at most a few, short): worked out from the page's own
// state, so they cost no model call and never suggest what the configuration contradicts. What is
// still missing is the question card's while it has something to ask; past it (a table, a broken rule)
// a reply asks the model, so the user is never left without a way on.
// ponytail: model-written replies would cost a round trip per turn; add them if users ask for more
// than next steps.

export type ReplyView = Pick<ConfigView, "missing" | "canEdit"> & {
  candidates: Pick<ConfigView["candidates"], "rows">;
  selection: Pick<ConfigView["selection"], "pick">;
};

const MAX = 4;

export function nextReplies(a: { kind: "configure" | "general" | "model" | "report"; view?: ReplyView; asking?: boolean }, t: (key: string) => string): string[] {
  if (a.kind === "general") return [t("ASSISTANT_REPLY_WAITING"), t("ASSISTANT_REPLY_REQUESTS")];
  if (a.kind === "model" || a.kind === "report") return [];
  const v = a.view;
  const keys = [
    v?.missing.length && !a.asking ? "ASSISTANT_REPLY_MISSING" : null,
    v && v.candidates.rows.length > 1 && v.selection.pick === null ? "ASSISTANT_REPLY_CANDIDATES" : null,
    v?.candidates.rows.length && (v.selection.pick !== null || v.candidates.rows.length === 1) && v.canEdit ? "ASSISTANT_REPLY_QUOTE" : null,
    "ASSISTANT_REPLY_SIMILAR",
  ].filter((k): k is string => !!k);
  return keys.slice(0, MAX).map(t);
}
