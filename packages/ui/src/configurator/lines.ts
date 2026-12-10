import type { LineRow } from "@confire/config-engine";
import type { DocLine } from "@confire/db/schema";
import { engineRows, regularOf, sameRows } from "@confire/db/draft-lines";

// Configure on a document form, the pure half (configure-lines spec §5.2–§5.4), staff's quotation forms and the
// portal's request form alike: the unsaved form kept in session storage while the configurator is open over it (a
// reload finds it), which configurations have fallen behind the form's lines, and what Configure does with the lines
// picked.

/** sessionStorage's three calls: a test passes its own. */
export type FormStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Row = Record<string, unknown>;

const KEY = "confire.quotation.";

/** The form as it stands, under its key (staff's create form: also the post's command id), for a reload while the
 *  configurator is open over it. */
export const saveForm = (key: string, record: Row, store: FormStore = sessionStorage) => store.setItem(KEY + key, JSON.stringify(record));

export function loadForm(key: string, store: FormStore = sessionStorage): Row | null {
  const raw = store.getItem(KEY + key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Row;
  } catch {
    return null;
  }
}

/** A form route's `?form` and `?config`: the form kept, and the configuration open over it (Configure.tsx). */
export const configSearch = (s: Record<string, unknown>): { form?: string; config?: string } => ({
  ...(typeof s.form === "string" && s.form ? { form: s.form } : {}),
  ...(typeof s.config === "string" && s.config ? { config: s.config } : {}),
});

/** A posted (or abandoned) form's entry. */
export const dropForm = (key: string, store: FormStore = sessionStorage) => store.removeItem(KEY + key);

/** The configurations the lines name, in order of first appearance. */
export const configIds = (lines: DocLine[]): string[] =>
  [...new Set(lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];

/** The configurations whose copy of their lines (`views`, the configuration's view) differs from the form's: the
 *  form is their truth, so each is sent its lines (configs.calculate). A price is not an engine field, so a typed
 *  price alone never makes one stale. A configuration not read yet is not judged. */
export const staleConfigs = (lines: DocLine[], views: Map<string, { lines: LineRow[] }>): string[] =>
  configIds(lines).filter((id) => {
    const v = views.get(id);
    return !!v && !sameRows(v.lines, engineRows(regularOf(lines, id)));
  });

/** What Configure does with the lines at `picked` (positions): ask for a model (nothing picked), open the one
 *  configuration they are, join lines of one model's item to their one configuration, make a new one — or refuse,
 *  saying why (an i18n key). */
export type ConfigureTarget =
  | { kind: "pick" }
  | { kind: "open"; configId: string }
  | { kind: "join"; configId: string; modelId: string; positions: number[] }
  | { kind: "new"; modelId: string; positions: number[] }
  | { kind: "refused"; reason: "UI_CONFIGURE_PLAIN_ITEM" | "UI_CONFIGURE_TWO_MODELS" | "UI_CONFIGURE_TWO_CONFIGS" | "UI_CONFIGURE_ALTERNATIVE" };

const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

export function configureTarget(lines: DocLine[], picked: number[], models: { id: string; quoteItemCode: string }[]): ConfigureTarget {
  if (!picked.length) return { kind: "pick" };
  const ls = picked.map((p) => lines[p]!).filter(Boolean);
  if (ls.some((l) => l.LineType === "dlt_Alternative")) return { kind: "refused", reason: "UI_CONFIGURE_ALTERNATIVE" };
  const modelOf = (l: DocLine) => models.find((m) => same(l.ItemCode, m.quoteItemCode));
  if (ls.some((l) => !modelOf(l))) return { kind: "refused", reason: "UI_CONFIGURE_PLAIN_ITEM" };
  const model = modelOf(ls[0]!)!;
  if (ls.some((l) => modelOf(l)!.id !== model.id)) return { kind: "refused", reason: "UI_CONFIGURE_TWO_MODELS" };
  const tags = configIds(ls);
  if (tags.length > 1) return { kind: "refused", reason: "UI_CONFIGURE_TWO_CONFIGS" };
  const [tag] = tags;
  if (!tag) return { kind: "new", modelId: model.id, positions: picked };
  return ls.every((l) => l.U_CF_Config === tag) ? { kind: "open", configId: tag } : { kind: "join", configId: tag, modelId: model.id, positions: picked };
}

/** The lines with those at `positions` tagged with the configuration. */
export const tagLines = <L extends DocLine>(lines: L[], positions: number[], configId: string): L[] =>
  lines.map((l, i) => (positions.includes(i) ? { ...l, U_CF_Config: configId } : l));
