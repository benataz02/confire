import type { ReactNode } from "react";
import { Bar, Button } from "@ui5/webcomponents-react";

/** The process page's floating footer: Create quote, the move to the next step and Move to ▾ for the rest
 *  (pipelines spec §5.4). One Emphasized action: the quote when there is one, else the next step. It rises
 *  in / drops out (global.css). */
export function ProcessFooter({ shown, onGone, quote, next, menu }: {
  /** confire-footer-in/-out (global.css): rises in while shown, drops out — then `onGone` unmounts it */
  shown: boolean;
  onGone: () => void;
  quote: null | { text: string; pending: boolean; onClick: () => void };
  /** the move into the step right after this one, when it is a custom one */
  next: null | { text: string; disabled: boolean; onClick: () => void };
  /** Move to ▾ (MoveMenu), or null */
  menu: ReactNode;
}) {
  // One control is not a toolbar (Bar's own rule); several are.
  const controls = (quote ? 1 : 0) + (next ? 1 : 0) + (menu ? 1 : 0);
  return (
    <Bar design="FloatingFooter" accessibleRole={controls > 1 ? "Toolbar" : "None"}
      className={shown ? "confire-footer-in" : "confire-footer-out"}
      onAnimationEnd={(e) => { if (e.animationName === "confire-footer-out") onGone(); }}
      endContent={
        <>
          {quote ? <Button design="Emphasized" disabled={quote.pending} onClick={quote.onClick}>{quote.text}</Button> : null}
          {next ? <Button design={quote ? "Default" : "Emphasized"} disabled={next.disabled} onClick={next.onClick}>{next.text}</Button> : null}
          {menu}
        </>
      } />
  );
}
