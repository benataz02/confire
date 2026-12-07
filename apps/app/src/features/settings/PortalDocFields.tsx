import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bar, BusyIndicator, Button, Dialog, FlexBox, MessageStrip, Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow,
  TableRowAction, Text,
} from "@ui5/webcomponents-react";
import { ColumnsTab, type ColumnItem } from "@confire/ui/list-report/GridSettingsDialog.tsx";
import { sameState } from "@confire/ui/views/views.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useI18n } from "../../i18n.ts";
import { client, orpc } from "../../orpc.ts";
import { b1Label } from "../docs/localize.ts";
import { Block } from "./Block.tsx";

// Settings → Portal → Document fields (spec §13.1, D19): which SAP fields clients see on their
// quotations, orders, deliveries and invoices. The options are the server's `pickable` list — the
// denylist is already applied — so this page cannot offer what save would refuse. An entity with
// no entry shows the code defaults; Reset removes the entry.

type Get = Awaited<ReturnType<typeof client.portalSettings.get>>;
type Entity = keyof Get["options"];
type Part = "header" | "lines";
type DocFields = Partial<Record<Entity, { header: string[]; lines: string[] }>>;

const PART_KEY: Record<Part, string> = { header: "ADMIN_PART_HEADER", lines: "ADMIN_PART_LINES" };

export function PortalDocFields() {
  const i18n = useI18n();
  const settings = useQuery(orpc.portalSettings.get.queryOptions());
  return (
    <Block id="portal-doc-fields" title={i18n.getText("ADMIN_DOC_FIELDS")} subtitle={i18n.getText("ADMIN_DOC_FIELDS_SUB")}>
      {settings.data ? <DocFieldsForm current={settings.data} />
        : settings.error ? <MessageStrip design="Negative" hideCloseButton>{settings.error.message}</MessageStrip>
        : <BusyIndicator active />}
    </Block>
  );
}

function DocFieldsForm({ current }: { current: Get }) {
  const i18n = useI18n();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<DocFields>(current.docFields as DocFields);
  const [editing, setEditing] = useState<{ entity: Entity; label: string; part: Part } | null>(null);
  // A refetch after save re-seeds the draft from what the server now holds.
  useEffect(() => setDraft(current.docFields as DocFields), [current.docFields]);

  const save = useMutation(orpc.portalSettings.save.mutationOptions({
    onSuccess: () => {
      toast(i18n.getText("ADMIN_PORTAL_SAVED"));
      void qc.invalidateQueries({ queryKey: orpc.portalSettings.get.key() });
    },
  }));

  const listOf = (entity: Entity) => draft[entity] ?? current.defaults;
  const setPart = (entity: Entity, part: Part, keys: string[]) =>
    setDraft((d) => ({ ...d, [entity]: { ...(d[entity] ?? current.defaults), [part]: keys } }));
  const reset = (entity: Entity) => setDraft(({ [entity]: _, ...rest }) => rest as DocFields);
  const dirty = !sameState(draft, current.docFields);

  const count = (entity: Entity, part: Part) => (draft[entity] ? String(draft[entity]![part].length) : i18n.getText("ADMIN_DEFAULT"));
  // The server's DOC_ENTITIES, in its order.
  const entities = (Object.keys(current.options) as Entity[]).map((entity) => ({ entity, label: b1Label(entity, (k) => i18n.getText(k)) }));

  return (
    <FlexBox direction="Column" style={{ gap: "1rem" }}>
      {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
      {/* Reset is a row action, kept in place (invisible) on a row still on the defaults. */}
      <Table accessibleName={i18n.getText("ADMIN_DOC_FIELDS")} overflowMode="Popin" rowActionCount={1}
        onRowActionClick={(e) => reset((e.detail.row as unknown as { rowKey: Entity }).rowKey)}
        headerRow={
          <TableHeaderRow>
            <TableHeaderCell minWidth="10rem">{i18n.getText("ADMIN_COL_DOCUMENT")}</TableHeaderCell>
            <TableHeaderCell minWidth="10rem">{i18n.getText("ADMIN_COL_HEADER_FIELDS")}</TableHeaderCell>
            <TableHeaderCell minWidth="10rem">{i18n.getText("ADMIN_COL_LINE_FIELDS")}</TableHeaderCell>
          </TableHeaderRow>
        }>
        {entities.map(({ entity, label }) => (
          <TableRow key={entity} rowKey={entity}
            actions={<TableRowAction icon="reset" text={i18n.getText("ADMIN_RESET")} invisible={!draft[entity]} />}>
            <TableCell><Text>{label}</Text></TableCell>
            {(["header", "lines"] as const).map((part) => (
              <TableCell key={part}>
                <FlexBox alignItems="Center" style={{ gap: "0.25rem" }}>
                  <Text style={draft[entity] ? undefined : { color: "var(--sapContent_LabelColor)" }}>{count(entity, part)}</Text>
                  <Button design="Transparent" icon="edit" tooltip={i18n.getText("ADMIN_EDIT")}
                    accessibleName={`${label}: ${i18n.getText(PART_KEY[part])} · ${i18n.getText("ADMIN_EDIT")}`}
                    onClick={() => setEditing({ entity, label, part })} />
                </FlexBox>
              </TableCell>
            ))}
          </TableRow>
        ))}
      </Table>
      <Text style={{ color: "var(--sapContent_LabelColor)" }}>
        {i18n.getText("ADMIN_DOC_FIELDS_NOTE")}
      </Text>
      <Button design="Emphasized" style={{ alignSelf: "start" }} disabled={!dirty || save.isPending}
        onClick={() => save.mutate({ docFields: draft })}>
        {save.isPending ? i18n.getText("ADMIN_SAVING") : i18n.getText("ADMIN_SAVE")}
      </Button>
      {editing ? (
        <FieldPicker
          title={`${editing.label}: ${i18n.getText(PART_KEY[editing.part])}`}
          selected={listOf(editing.entity)[editing.part]}
          options={current.options[editing.entity][editing.part]}
          onConfirm={(keys) => { setPart(editing.entity, editing.part, keys); setEditing(null); }}
          onClose={() => setEditing(null)} />
      ) : null}
    </FlexBox>
  );
}

/** The grids' own p13n panel (search, tick, reorder): the picked fields first, in order, then the
 *  rest in SAP's order. A picked key the options no longer offer (a UDF since removed) is dropped. */
export function FieldPicker({ title, selected, options, onConfirm, onClose }: {
  // labels in `title` and `options` are already translated by the caller, except SAP field names.
  title: string;
  selected: string[];
  options: { key: string; label: string }[];
  onConfirm: (keys: string[]) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<ColumnItem[]>(() => {
    const byKey = new Map(options.map((o) => [o.key, o]));
    const picked = selected.flatMap((k) => (byKey.has(k) ? [{ ...byKey.get(k)!, visible: true }] : []));
    return [...picked, ...options.filter((o) => !selected.includes(o.key)).map((o) => ({ ...o, visible: false }))];
  });
  const i18n = useI18n();
  return (
    <Dialog open onClose={onClose} headerText={title} resizable className="confire-flush"
      style={{ width: "min(40rem, 95vw)", height: "min(36rem, 85vh)" }}
      footer={
        <Bar design="Footer" endContent={
          <>
            <Button design="Emphasized" onClick={() => onConfirm(items.filter((i) => i.visible).map((i) => i.key))}>{i18n.getText("ADMIN_OK")}</Button>
            <Button design="Transparent" onClick={onClose}>{i18n.getText("ADMIN_CANCEL")}</Button>
          </>
        } />
      }>
      <ColumnsTab items={items} onChange={setItems} />
    </Dialog>
  );
}
