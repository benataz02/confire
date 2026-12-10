import { useEffect, useRef, useState } from "react";
import {
  Bar, Button, Link, MessageItem, MessageView, MessageViewButton, ResponsivePopover, ToolbarItem,
  type ButtonDomRef,
} from "@ui5/webcomponents-react";
import { useUiI18n } from "../i18n.ts";

/** One row in a page's message popover. */
export type PageMessage = {
  /** react key — stable across renders so the open list doesn't rebuild under the user */
  id: string;
  type: "Negative" | "Critical" | "Information" | "Positive";
  /** the title, one line: the problem, or for a failed call what failed */
  text: string;
  /** the description under it: the field it is about, or why the call failed (the server's message) */
  detail?: string;
  /** group header — the title of the ObjectPageSection the message belongs to */
  group: string;
  /** id of the ObjectPageSection to open on click */
  section?: string;
  /** CSS selector of the control to scroll to and focus once that section has rendered */
  anchor?: string;
};

// The button reflects the highest severity on the page (the Fiori rule for MessageViewButton), and
// the same order picks which type the counter counts.
const SEVERITY = ["Negative", "Critical", "Information", "Positive"] as const;

// An anchor points either at a UI5 control (an ExprInput's id, a tree row) or at a plain wrapper
// around one (a form field's `data-field`), so dive into a wrapper and take whatever field it holds.
const FIELD = "ui5-input,ui5-textarea,ui5-select,ui5-combobox,ui5-multi-combobox,ui5-multi-input,ui5-step-input,"
  + "ui5-date-picker,ui5-checkbox,ui5-radio-button,ui5-switch,ui5-slider";

/** Scroll to and focus a control the section switch has not rendered yet — in IconTabBar mode the
 *  target only exists a frame or two after `selectedSectionId` changes.
 *  ponytail: a fixed frame budget, not a MutationObserver. An anchor that never appears (a field
 *  that only exists inside a dialog) simply leaves the user on the right section, which is the point. */
function focusWhenReady(selector: string, tries = 30) {
  const host = document.querySelector<HTMLElement>(selector);
  if (!host) {
    if (tries > 0) requestAnimationFrame(() => focusWhenReady(selector, tries - 1));
    return;
  }
  host.scrollIntoView({ block: "center" });
  (host.localName.startsWith("ui5-") ? host : (host.querySelector<HTMLElement>(FIELD) ?? host)).focus();
}

/** Negative messages under a section, for its anchor or tab (the Fiori anchor-bar counter). */
export const negativeCount = (messages: PageMessage[], section: string) =>
  messages.filter((m) => m.section === section && m.type === "Negative").length;

/**
 * How many actions came back refused, counted off signals: each time one turns into a new truthy
 * value (a new error object, a new failure key) the count goes up. What it starts with does not
 * count — loading a page is not an action. Hand the count to {@link PageMessages}' `openOn`.
 */
export function useRefusals(...signals: unknown[]): number {
  const prev = useRef(signals);
  const [count, setCount] = useState(0);
  useEffect(() => {
    const fresh = signals.filter((s, i) => s && !Object.is(s, prev.current[i])).length;
    prev.current = signals;
    if (fresh) setCount((n) => n + fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, signals);
  return count;
}

/**
 * The page's whole message state as one title action: severity and count on the button, the list
 * grouped by ObjectPageSection in the popover. A message's title is a link that lands on the
 * offending field; a click elsewhere on the row opens its details, as MessageView does.
 *
 * A Toolbar child: it brings its own ToolbarItem (never overflows), as MessageViewButton has no
 * Toolbar counterpart.
 *
 * Opens itself only when `openOn` goes up (an action came back refused) and there is a Negative
 * message to show — never while typing, never for warnings.
 */
export function PageMessages({ messages, okText, onSection, openOn }: {
  messages: PageMessage[];
  /** what the popover says when there is nothing wrong */
  okText?: string;
  onSection: (id: string) => void;
  /** refused actions so far ({@link useRefusals}, or the record's `refused`) */
  openOn?: number;
}) {
  const i18n = useUiI18n();
  const button = useRef<ButtonDomRef>(null);
  const [open, setOpen] = useState(false);
  const worst = SEVERITY.find((t) => messages.some((m) => m.type === t)) ?? "Positive";
  const counter = messages.filter((m) => m.type === worst).length;
  const ok = okText ?? i18n.getText("UI_NO_ISSUES");

  const seen = useRef(openOn);
  useEffect(() => {
    if (openOn === seen.current) return;
    seen.current = openOn;
    if (messages.some((m) => m.type === "Negative")) setOpen(true);
  }, [openOn, messages]);

  // The popover is mounted only while open (closed, its MessageView re-rendered with every keystroke on
  // the page), so it always opens on the list, never on the last details page.
  const close = () => setOpen(false);
  const go = (m: PageMessage) => {
    close();
    if (m.section) onSection(m.section);
    if (m.anchor) focusWhenReady(m.anchor);
  };
  // The row underneath opens the details on a click and on Enter; the link's own press must not.
  const title = (m: PageMessage) => (m.section || m.anchor ? (
    <Link wrappingType="None" onClick={(e) => { e.stopPropagation(); go(m); }}
      onKeyDown={(e) => { if (e.key === "Enter") e.stopPropagation(); }}>
      {m.text}
    </Link>
  ) : m.text);

  return (
    <ToolbarItem overflowPriority="NeverOverflow">
      <MessageViewButton ref={button} type={worst} counter={counter}
        accessibilityAttributes={{ hasPopup: "dialog", expanded: open ? "true" : "false" }}
        tooltip={messages.length
          ? i18n.getText(messages.length === 1 ? "UI_MSG_COUNT_ONE" : "UI_MSG_COUNT_MANY", String(messages.length))
          : ok}
        onClick={() => setOpen(true)} />
      {/* The size is the popover's, not the MessageView's: a resize sets the popover's own width and
          height, and MessageView (its panes at height:100%) fills whatever that is. Until then its
          height is the list's own. The cap is ours: UI5's leaves no margin below a full-height
          popover, which cuts its bottom resize handle off. */}
      {open && button.current ? <ResponsivePopover className="confire-msgpop" headerText={i18n.getText("UI_MESSAGES")} opener={button.current}
        open onClose={close} resizable
        style={{ width: "26rem", maxHeight: "calc(100vh - 2rem)" }}
        footer={
          <Bar design="Footer"
            endContent={<Button design="Transparent" onClick={close}>{i18n.getText("UI_CLOSE")}</Button>} />
        }>
        <MessageView groupItems showDetailsPageHeader>
          {messages.length === 0 ? (
            <MessageItem type="Positive" titleText={ok} />
          ) : (
            messages.map((m) => (
              // The details page is the title over the description. MessageItem opens it only for an
              // item with a body — or a title too long for its row — so one without a description
              // and a short title is just its row.
              <MessageItem key={m.id} type={m.type} groupName={m.group} titleText={title(m)}
                subtitleText={m.detail}>
                {m.detail}
              </MessageItem>
            ))
          )}
        </MessageView>
      </ResponsivePopover> : null}
    </ToolbarItem>
  );
}
