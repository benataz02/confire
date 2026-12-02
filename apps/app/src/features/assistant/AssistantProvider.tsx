import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { AssistantShellContext as Ctx, type ModelDraftHandle } from "./shell.ts";
import { takeQueued, targetOf } from "./modelBridge.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useI18n } from "../../i18n.ts";
import { orFallback } from "../../lazy.ts";

// Fetched on the first open, not with every page: the chat brings TanStack AI, markdown and the cards.
// A chunk that fails to load says so and leaves the page alone.
const AssistantPanel = lazy(orFallback<ComponentType>(() => import("./AssistantPanel.tsx").then((m) => ({ default: m.AssistantPanel })), PanelUnavailable));

function PanelUnavailable() {
  const i18n = useI18n();
  useEffect(() => { toast(i18n.getText("ASSISTANT_LOAD_FAILED")); }, [i18n]);
  return null;
}

// The panel is shell state, not page state (assistant spec §4.2): open or not, the page's unsaved
// edit, and each configuration's open questions live here, around the whole app shell, so a thread
// survives navigation. Once opened the panel stays mounted (hidden when closed): closing it must not
// cut off an answer still streaming. It is the one place a chat is drawn (Joule spec §5.1), so one
// thread is never live in two places. The context itself is `shell.ts` (why there: its comment).

export function AssistantProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const dirtyNow = useRef(false);
  const dirty = useCallback(() => dirtyNow.current, []);
  const setDirty = useCallback((b: boolean) => { dirtyNow.current = b; }, []);
  const [questionKeys, setAll] = useState<Record<string, string[]>>({});
  const toggle = useCallback(() => { setMounted(true); setOpen((o) => !o); }, []);
  const close = useCallback(() => setOpen(false), []);
  const [asked, setAsked] = useState<{ text?: string; at: number } | null>(null);
  const openChat = useCallback((text?: string) => { setMounted(true); setOpen(true); setAsked({ text, at: Date.now() }); }, []);
  const setQuestionKeys = useCallback((configId: string, keys: string[]) =>
    setAll((all) => (sameKeys(all[configId], keys) ? all : { ...all, [configId]: keys })), []);
  // The builder and what the chat asked of it before it was on screen. Refs, not state: the draft
  // changes with every keystroke, and nothing draws from them.
  const draft = useRef<ModelDraftHandle | null>(null);
  const queue = useRef<{ target: string; act: (h: ModelDraftHandle) => void }[]>([]);
  const modelDraft = useCallback(() => draft.current, []);
  const setModelDraft = useCallback((h: ModelDraftHandle | null) => {
    draft.current = h;
    if (!h) return;
    const [mine, rest] = takeQueued(queue.current, targetOf(h));
    queue.current = rest;
    for (const a of mine) a.act(h);
  }, []);
  const onModel = useCallback((target: string, act: (h: ModelDraftHandle) => void) => {
    if (draft.current && targetOf(draft.current) === target) act(draft.current);
    else queue.current.push({ target, act });
  }, []);
  const clearModelQueue = useCallback(() => { queue.current = []; }, []);
  const value = useMemo(() => ({ open, toggle, close, openChat, asked, dirty, setDirty, questionKeys, setQuestionKeys, modelDraft, setModelDraft, onModel, clearModelQueue }),
    [open, toggle, close, openChat, asked, dirty, setDirty, questionKeys, setQuestionKeys, modelDraft, setModelDraft, onModel, clearModelQueue]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {mounted ? <Suspense fallback={null}><AssistantPanel /></Suspense> : null}
    </Ctx.Provider>
  );
}

const sameKeys = (a: string[] | undefined, b: string[]) => (a ?? []).join("\u0000") === b.join("\u0000");
