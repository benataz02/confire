import { ENTITY_GROUPS, type EntityGroup } from "@confire/b1";
import { levelOf, type SapLevel, type SapPreset } from "@confire/db/sap-access";

// Settings → Users' matrix as data (sap-permissions spec, UI): SAP's entity sets grouped like SAP's own
// menu, each with the level drawn for it. Pure, so the counting and the inheritance rule are tested apart
// from the table.

/** One entry of `access.get`'s `entities`. */
export type Entity = { name: string; label: string; group: EntityGroup };

export type Row = {
  id: string; label: string; name?: string; group?: EntityGroup;
  level: SapLevel | "mixed"; base?: SapLevel /* from role, user view */; changed?: boolean; subRows?: Row[];
  summary?: { read: number; write: number; total: number };
};

/** The matrix: one group row per non-empty group in ENTITY_GROUPS order, its entities as `subRows`.
 *  `doc` is what is drawn (a preset, or a user's resolved access); `base` the user's preset, null for a
 *  preset. `search` keeps the entities whose label or name contains it, and the groups that still have one. */
export function treeOf(entities: Entity[], doc: SapPreset, base: SapPreset | null, search: string): Row[] {
  const q = search.trim().toLowerCase();
  const byGroup = new Map<EntityGroup, Row[]>();
  for (const e of entities) {
    if (q && !e.label.toLowerCase().includes(q) && !e.name.toLowerCase().includes(q)) continue;
    const level = levelOf(doc, e.name);
    const row: Row = { id: e.name, label: e.label, name: e.name, group: e.group, level };
    if (base) {
      row.base = levelOf(base, e.name);
      row.changed = row.base !== level;
    }
    byGroup.set(e.group, [...(byGroup.get(e.group) ?? []), row]);
  }
  return ENTITY_GROUPS.flatMap((g) => {
    const rows = byGroup.get(g);
    if (!rows) return [];
    const levels = new Set(rows.map((r) => r.level));
    const count = (l: SapLevel) => rows.filter((r) => r.level === l).length;
    return [{
      id: `group:${g}`, label: g, group: g,
      level: levels.size === 1 ? rows[0]!.level : "mixed",
      summary: { read: count("read"), write: count("write"), total: rows.length },
      subRows: rows,
    }];
  });
}

/** The document after setting `names` to `level` as it is (Write on any set); an entry equal to
 *  what it would inherit (the fallback for a preset, the preset's level for a user) is removed. */
export function setLevel(doc: Record<string, SapLevel>, names: string[], level: SapLevel, inherit: (name: string) => SapLevel): Record<string, SapLevel> {
  const next = { ...doc };
  for (const name of names) {
    if (level === inherit(name)) delete next[name];
    else next[name] = level;
  }
  return next;
}

/** A user's exceptions that still change something: an entry the preset has since come to match is not one. */
export const changesOf = (levels: Record<string, SapLevel>, preset: SapPreset): number =>
  Object.entries(levels).filter(([name, l]) => l !== levelOf(preset, name)).length;
