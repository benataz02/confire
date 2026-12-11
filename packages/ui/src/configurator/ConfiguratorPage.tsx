import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  Bar, Button, Form, FormGroup, FormItem, Input, Label, ObjectPage, ObjectPageSection, ObjectPageTitle, Text, Title,
  Toolbar, ToolbarButton,
} from "@ui5/webcomponents-react";
import { errorBox } from "../feedback/confirm.ts";
import { PageMessages, type PageMessage } from "../feedback/PageMessages.tsx";
import { toast } from "../feedback/toast.ts";
import { useUiI18n } from "../i18n.ts";
import { FORM_LAYOUT } from "../object-page/formLayout.ts";
import { PageBreadcrumbs, type Crumb } from "../shell/PageBreadcrumbs.tsx";
import { BatchField } from "./ConfiguratorForm.tsx";
import { GENERAL_SECTION } from "./formHelpers.ts";
import type { InputPatch, useConfigEdit } from "./patch.ts";

// A configuration's page (configure-lines spec §5.7), staff's and the portal's: one scrolling page — the title with
// its trail, messages and Edit; General (the configuration's name, its product, the extra quantities); then the page's
// own sections (the model's, and what each side shows of the figures). It shows the configuration as stored; Edit
// starts an edit nothing stores until Save, Cancel drops (useConfigEdit, document-lines-edit spec §6.6). Drawn over
// the document form it was opened from (`onBack`, Configure.tsx), it opens editing, and Save or Cancel go back to the
// form.

type Editor = ReturnType<typeof useConfigEdit<unknown>>;

export function ConfiguratorPage({
  pageRef, name, product, crumbs, editor, version, canEdit, onBack, messages, refused, tools, lineCount, batches,
  generalTop, generalBottom, children,
}: {
  pageRef?: (el: HTMLElement | null) => void;
  /** as the user sees it: their pending edit over the stored one */
  name: string;
  /** the model's name, or what stands for it (staff: a link to the model builder) */
  product: { name: string; value?: ReactNode };
  crumbs: Crumb[];
  editor: Editor;
  /** the configuration's `updatedAt`: what an edit starts from, and Save checks */
  version: string;
  /** the server says it may be written */
  canEdit: boolean;
  onBack?: () => void;
  messages: PageMessage[];
  /** what opens the messages by itself (useRefusals) */
  refused: number;
  /** the title's own extra controls */
  tools?: ReactNode;
  lineCount: number;
  /** the extras, as the user sees them */
  batches: number[];
  generalTop?: ReactNode;
  generalBottom?: ReactNode;
  /** the sections after General, one flat array (ObjectPage reads them one level deep) */
  children: (ReactElement | boolean)[];
}) {
  const ui = useUiI18n();
  const t = (k: string) => ui.getText(k);
  const [page, setPage] = useState<HTMLElement | null>(null);
  const { queue } = editor;
  const editable = canEdit && editor.editing;
  const commit = (p: InputPatch) => queue.commit(p);
  // Over its form: editing at once.
  const started = useRef(false);
  useEffect(() => {
    if (!onBack || started.current || !canEdit) return;
    started.current = true;
    editor.start(version);
  }, [canEdit]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => void editor.save().then((saved) => {
    if (!saved) return;
    toast(t("UI_CONFIG_SAVED"));
    onBack?.();
  }, (e: Error) => void errorBox({ title: t("UI_SAVE_FAILED"), message: e.message }));
  const cancel = () => void editor.cancel().then((ended) => { if (ended) onBack?.(); });
  // Mounted while editing and through its out animation, which unmounts it.
  const [footerUp, setFooterUp] = useState(false);
  if (editor.editing && !footerUp) setFooterUp(true);
  // Focus first: focus entering the content sets the page's scroll padding, so the section lands below the title.
  const goSection = (section: string) => {
    const el = page?.querySelector<HTMLElement>(`[id="ObjectPageSection-${section}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "start" });
  };
  const title = name.trim() || product.name;

  return (
    <ObjectPage hidePinButton ref={(el: HTMLElement | null) => { setPage(el); pageRef?.(el); }}
      titleArea={
        <ObjectPageTitle header={<Title>{title}</Title>} subHeader={product.name !== title ? <Text>{product.name}</Text> : undefined}
          breadcrumbs={<PageBreadcrumbs current={title} items={crumbs} />}
          actionsBar={
            <Toolbar design="Transparent">
              {/* A Toolbar only measures — and overflows — its own item types: the plain controls are wrapped. */}
              {editor.editing ? <PageMessages messages={messages} openOn={refused} onSection={goSection} /> : null}
              {/* An edit that never reached the server is kept; this sends it again. */}
              {queue.error && !queue.error.refused ? (
                <ToolbarButton icon="refresh" design="Transparent" text={t("UI_CONFIG_RETRY")} onClick={queue.retry} />
              ) : null}
              {canEdit && !editor.editing ? (
                <ToolbarButton design="Emphasized" icon="edit" text={t("UI_EDIT")} onClick={() => editor.start(version)} />
              ) : null}
              {tools}
            </Toolbar>
          } />
      }
      footerArea={footerUp ? (
        <Bar design="FloatingFooter" className={editor.editing ? undefined : "confire-footer-out"}
          onAnimationEnd={(e) => { if (e.animationName === "confire-footer-out") setFooterUp(false); }}
          endContent={<>
            {/* Enabled while a preview is out (they are quick: disabling it flickered); Save waits for it. */}
            <Button design="Emphasized" disabled={editor.saving} onClick={save}>{t("UI_SAVE")}</Button>
            <Button disabled={editor.saving} onClick={cancel}>{t("UI_CANCEL")}</Button>
          </>} />
      ) : undefined}>
      {[
        <ObjectPageSection key={GENERAL_SECTION} id={GENERAL_SECTION} titleText={t("UI_CONFIG_GENERAL")}>
          <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            {generalTop}
            {/* `required` + a negative state on the empty name: the Fiori way to say what the messages say. */}
            <Form accessibleName={t("UI_CONFIG_GENERAL")} layout={FORM_LAYOUT}
              accessibleMode={editable ? "Edit" : "Display"} itemSpacing={editable ? "Normal" : "Large"}>
              <FormGroup>
                <FormItem labelContent={<Label showColon for={editable ? "cfg-name" : undefined} required>{t("UI_CONFIG_NAME")}</Label>}>
                  {editable ? (
                    <Input id="cfg-name" value={name} style={{ width: "100%" }} maxlength={200}
                      valueState={name.trim() ? "None" : "Negative"} valueStateMessage={<div>{t("UI_CONFIG_NAME_HINT")}</div>}
                      onChange={(e) => {
                        const v = (e.target.value ?? "").trim();
                        if (v && v !== name) commit({ name: v });
                      }} />
                  ) : <Text>{name}</Text>}
                </FormItem>
                <FormItem labelContent={<Label showColon>{t("UI_CONFIG_PRODUCT")}</Label>}>
                  {/* Beside an input, a value needs the input's box. */}
                  {editable ? <div className="confire-form-value">{product.value ?? <Text>{product.name}</Text>}</div>
                    : product.value ?? <Text>{product.name}</Text>}
                </FormItem>
                <BatchField batches={batches} label={t(lineCount === 1 ? "UI_CONFIG_EXTRA_QUANTITIES" : "UI_CONFIG_EXTRA_MULTIPLIERS")}
                  onChange={editable ? (next) => commit({ batches: next }) : undefined} />
              </FormGroup>
            </Form>
            {generalBottom}
          </div>
        </ObjectPageSection>,
        ...children,
      ]}
    </ObjectPage>
  );
}
