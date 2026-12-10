import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  Bar, Button, Dialog, List, ListItemStandard, MessageStrip, ToolbarButton, type ToolbarButtonDomRef,
} from "@ui5/webcomponents-react";
import type { DocLine } from "@confire/db/schema";
import { regularOf } from "@confire/db/draft-lines";
import { errorBox } from "../feedback/confirm.ts";
import { useUiI18n } from "../i18n.ts";
import type { Selection } from "../list-report/Grid.tsx";
import type { ObjectRecord } from "../object-page/useObjectRecord.ts";
import type { Row } from "../types.ts";
import { configureTarget, tagLines } from "./lines.ts";

// Configure on a document form (configure-lines spec §5.3), staff's quotation forms and the portal's request form
// alike: the lines grid's toolbar button, and the configurator drawn over the form. Nothing is stored but the
// configuration: a new one is a draft its creator alone sees, which the form's Save links (staff's post or update,
// the customer's request Save). The form stays mounted beneath the configurator, hidden and inert, so back on it only
// what the configuration changed moves; its URL names the configuration (`?config=<id>`) and the form's key
// (`?form=<key>`, under which `store` keeps the form), so a reload or Back finds both.

type Model = { id: string; name: string; quoteItemCode: string };
/** The app's procedures, as plain functions (an oRPC client is a Proxy: never a prop). */
export type ConfigureApi = {
  models: () => Promise<Model[]>;
  /** a draft of the model over `lines`, or (none) over one new line of its item, answered as `line` */
  create: (input: { modelId: string; lines?: DocLine[] }) => Promise<{ configId: string; line: DocLine }>;
  /** the configuration's lines as the form holds them now: a no-op when its copy is the same */
  calculate: (input: { id: string; lines: DocLine[] }) => Promise<unknown>;
};
/** Open the configurator over the form: `next`, the form as just changed (state lands later); `from`, the control
 *  that gets focus back. */
export type OpenConfig = (configId: string, next?: Row, from?: HTMLElement | null) => void;

const STACK: CSSProperties = { display: "grid", height: "100%" };
const LAYER: CSSProperties = { gridArea: "1 / 1", minWidth: 0, minHeight: 0 };

/** The configurator over the form: `config` from the URL, `store` keeps the form under `formKey` for a reload.
 *  Opened from here, the way back is Back, so the configurator leaves nothing ahead in the history. */
export function useConfigOverlay(o: { formKey: string; config?: string; formData: Row; store: (form: Row) => void }) {
  const navigate = useNavigate();
  const router = useRouter();
  const openedHere = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const open: OpenConfig = (configId, next = o.formData, from) => {
    o.store(next);
    openedHere.current = true;
    opener.current = from ?? null;
    void navigate({ to: ".", hash: true, search: (prev: Record<string, unknown>) => ({ ...prev, form: o.formKey, config: configId }), ignoreBlocker: true } as never);
  };
  const close = () => {
    if (openedHere.current) {
      openedHere.current = false;
      return router.history.back();
    }
    void navigate({ to: ".", hash: true, search: (prev: Record<string, unknown>) => ({ ...prev, config: undefined }), replace: true, ignoreBlocker: true } as never);
  };
  useEffect(() => {
    if (o.config || !opener.current) return;
    opener.current.focus();
    opener.current = null;
  }, [o.config]);
  return { open, close };
}

/** The form and the configurator over it share one cell; the form stays laid out (its scroll, its grid) while hidden. */
export function ConfigOverlay({ config, page, children }: { config?: string; page: (configId: string) => ReactNode; children: ReactNode }) {
  return (
    <div style={STACK}>
      <div style={{ ...LAYER, ...(config ? { visibility: "hidden" } : {}) }} inert={!!config}>{children}</div>
      {config ? <div key={config} style={LAYER}>{page(config)}</div> : null}
    </div>
  );
}

/** Configure on the lines grid's toolbar (configureTarget): nothing picked asks for a product, one configuration's
 *  lines open it, lines of one product's item join its configuration or make a new one. `linesKey`: the form's lines.
 *  `frozen`: in a posted quotation's edit, whether lines (positions) or a configuration may not be configured. */
export function Configure({ sel, record, linesKey, api, open, frozen }: {
  sel: Selection; record: ObjectRecord; linesKey: string; api: ConfigureApi; open: OpenConfig;
  frozen?: (positions: number[], configId?: string) => boolean;
}) {
  const ui = useUiI18n();
  const text = (k: string) => ui.getText(k);
  const [models, setModels] = useState<Model[] | null>(null);
  const [busy, setBusy] = useState(false);
  // What focus goes back to when the configurator closes: the product dialog has taken it by then.
  const button = useRef<ToolbarButtonDomRef>(null);
  const linesOf = (r: Row) => (Array.isArray(r[linesKey]) ? (r[linesKey] as DocLine[]) : []);
  /** The form with these lines, kept for the configurator and put on the page. */
  const withLines = (next: DocLine[]) => {
    record.update((x) => ({ ...x, [linesKey]: next }));
    return { ...record.formData, [linesKey]: next };
  };
  const run = async (step: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await step();
    } catch (e) {
      void errorBox({ title: text("UI_CONFIGURE"), message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const configure = () => run(async () => {
    const lines = linesOf(record.formData);
    const picked = sel.rows.map((r) => r["#i"] as number).sort((a, b) => a - b);
    const t = configureTarget(lines, picked, await api.models());
    if (frozen?.(picked, "configId" in t ? t.configId : undefined)) throw new Error(text("UI_CONFIGURE_FROZEN"));
    switch (t.kind) {
      case "pick": return setModels(await api.models());
      case "refused": throw new Error(text(t.reason));
      // Its copy of the lines first: the configurator prices what the form holds.
      case "open":
        await api.calculate({ id: t.configId, lines: regularOf(lines, t.configId) });
        return open(t.configId, undefined, button.current);
      case "join": {
        const next = tagLines(lines, t.positions, t.configId);
        await api.calculate({ id: t.configId, lines: regularOf(next, t.configId) });
        sel.clear();
        return open(t.configId, withLines(next), button.current);
      }
      case "new": {
        const c = await api.create({ modelId: t.modelId, lines: t.positions.map((p) => lines[p]!) });
        sel.clear();
        return open(c.configId, withLines(tagLines(lines, t.positions, c.configId)), button.current);
      }
    }
  });
  const add = (modelId: string) => run(async () => {
    setModels(null);
    const c = await api.create({ modelId });
    open(c.configId, withLines([...linesOf(record.formData), { ...c.line, U_CF_Config: c.configId }]), button.current);
  });

  return (
    <>
      <ToolbarButton ref={button} design="Transparent" icon="settings" disabled={busy} onClick={() => void configure()} text={text("UI_CONFIGURE")} />
      {/* On the body: the button sits in the grid's Toolbar, which takes toolbar items only. */}
      {models ? createPortal(
        <Dialog open headerText={text("UI_CONFIGURE_PICK")} onClose={() => setModels(null)} style={{ width: "30rem" }}
          footer={<Bar design="Footer" endContent={<Button design="Transparent" onClick={() => setModels(null)}>{text("UI_CANCEL")}</Button>} />}>
          {models.length === 0 ? <MessageStrip design="Information" hideCloseButton>{text("UI_CONFIGURE_NONE")}</MessageStrip> : (
            <List onItemClick={(e) => {
              const id = (e.detail.item as HTMLElement).dataset.id;
              if (id) void add(id);
            }}>
              {models.map((m) => <ListItemStandard key={m.id} data-id={m.id} description={m.quoteItemCode}>{m.name}</ListItemStandard>)}
            </List>
          )}
        </Dialog>, document.body) : null}
    </>
  );
}
