import type { AnyTextAdapter, ChatMiddleware } from "@tanstack/ai";
import { anthropicText } from "@tanstack/ai-anthropic";
import { webFetchTool, webSearchTool } from "@tanstack/ai-anthropic/tools";

// The provider seam (assistant spec §4.4, §6): the chat and the extraction run on ASSISTANT_MODEL, the
// intake (a classification of the drop: which model, which customer, a name) on the cheaper
// ASSISTANT_INTAKE_MODEL. No per-tenant choice. Tests swap the adapter for a fake; with neither a key
// nor a fake the assistant is unavailable.

// `||`, not `??`: compose passes an unset variable as "".
export const ASSISTANT_MODEL = process.env.ASSISTANT_MODEL || "claude-sonnet-5-5";
export const INTAKE_MODEL = process.env.ASSISTANT_INTAKE_MODEL || "claude-haiku-5-5";

/** The chat's effort. Sonnet 5.5's own default is `high`; `scripts/assistant-eval.ts --chat
 *  --effort` measures the others before this moves. */
export const CHAT_EFFORT = (process.env.ASSISTANT_EFFORT || "high") as "low" | "medium" | "high" | "xhigh" | "max";

let testAdapter: AnyTextAdapter | null = null;

/** Tests only: answer every call with this adapter (null restores the real one). */
export function useTestAdapter(a: AnyTextAdapter | null): void {
  testAdapter = a;
}

/** The adapter a call runs on. The key is read from ANTHROPIC_API_KEY, server env only. For the 5.5
 *  models it opens both mid-conversation channels (`@tanstack/ai-anthropic` 1.3.1), except through a
 *  proxy (ANTHROPIC_BASE_URL): a skill's tools and a page's model block join a thread where they
 *  arrive, so the cached prefix holds. */
export function textAdapter(model: string = ASSISTANT_MODEL): AnyTextAdapter {
  return testAdapter ?? anthropicText(model as "claude-sonnet-5-5");
}

/** The server-side refusal fallback (`fallbacks: "default"`; the adapter adds the beta header) where
 *  the model has one: Sonnet 5.5 and Opus 5.5 on the Claude API. Haiku 5.5 has none. */
export function modelOptions(model: string = ASSISTANT_MODEL): Record<string, unknown> {
  return /^claude-(sonnet|opus)-5-5$/.test(model) ? { fallbacks: "default" } : {};
}

export const available = (): boolean => testAdapter !== null || !!process.env.ANTHROPIC_API_KEY;

/** Claude's server tools for the CRM's research (spec 2026-11-23 §5.4), capped per call. The basic
 *  variants: the installed adapter names `web_search_20250305`, and `web_fetch_20250910` returns a page's
 *  whole text — what the quote check needs (the dynamic-filtering variants may hand the model less). */
export function webTools(a: { searches: number; fetches?: number }) {
  return [
    webSearchTool({ name: "web_search", type: "web_search_20250305", max_uses: a.searches }),
    ...(a.fetches ? [webFetchTool({ max_uses: a.fetches, max_content_tokens: 30_000 })] : []),
  ];
}

/** Every page web fetch returned in a run, by URL, as text (a PDF is skipped: nothing to quote from). The
 *  adapter hands a server tool's result to the stream as a tool call's metadata. */
export function fetchedPages(pages: Map<string, string>): ChatMiddleware {
  return {
    name: "fetched-pages",
    onChunk: (_ctx, chunk) => {
      if (chunk.type !== "TOOL_CALL_START") return;
      const a = (chunk.metadata as { anthropic?: { resultBlockType?: string; result?: unknown } } | undefined)?.anthropic;
      if (a?.resultBlockType !== "web_fetch_tool_result") return;
      const r = a.result as { type?: string; url?: string; content?: { source?: { type?: string; data?: unknown } } } | undefined;
      const src = r?.content?.source;
      if (r?.type === "web_fetch_result" && r.url && src?.type === "text" && typeof src.data === "string") pages.set(r.url, src.data);
    },
  };
}
