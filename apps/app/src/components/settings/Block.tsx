import type { ReactNode } from "react";
import { FlexBox, ObjectPageSubSection, Text } from "@ui5/webcomponents-react";

/** One Settings block: an ObjectPageSubSection (its title and actions where a card header was) with
 *  the line saying what it is for. Rendered by a component inside its section, so the tab bar lists
 *  no subsections: each tab is one page of blocks. */
export function Block({ id, title, subtitle, actions, children }: {
  id: string; title: string; subtitle?: string; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <ObjectPageSubSection id={id} titleText={title} actions={actions}>
      {/* The subsection paints the panel but leaves its content flush with the edge. */}
      <FlexBox direction="Column" style={{ padding: "1rem", gap: "0.75rem" }}>
        {subtitle ? <Text style={{ color: "var(--sapContent_LabelColor)" }}>{subtitle}</Text> : null}
        {children}
      </FlexBox>
    </ObjectPageSubSection>
  );
}
