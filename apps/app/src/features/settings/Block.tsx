import type { ReactNode } from "react";
import { FlexBox, ObjectPageSubSection, Text } from "@ui5/webcomponents-react";

/** One Settings block: an ObjectPageSubSection (its title and actions where a card header was) with
 *  the line saying what it is for. Rendered by a component inside its section, so the tab bar lists
 *  no subsections: each tab is one page of blocks. */
export function Block({ id, title, subtitle, actions, fill, children }: {
  id: string; title: string; subtitle?: string; actions?: ReactNode; children: ReactNode;
  /** In a `fitContent` section: the block takes the page's height and its last child the rest of it.
   *  A grid, as its rows reach the subsection's own content box, which takes no style of ours. */
  fill?: boolean;
}) {
  return (
    <ObjectPageSubSection id={id} titleText={title} actions={actions}
      style={fill ? { flex: 1, minHeight: 0, display: "grid", gridTemplateRows: "auto minmax(0, 1fr)", gridTemplateColumns: "minmax(0, 1fr)" } : undefined}>
      {/* The subsection paints the panel but leaves its content flush with the edge. */}
      <FlexBox direction="Column" style={{ padding: "1rem", gap: "0.75rem", ...(fill ? { height: "100%", boxSizing: "border-box" } : {}) }}>
        {subtitle ? <Text style={{ color: "var(--sapContent_LabelColor)" }}>{subtitle}</Text> : null}
        {children}
      </FlexBox>
    </ObjectPageSubSection>
  );
}
