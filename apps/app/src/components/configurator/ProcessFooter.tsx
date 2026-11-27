import { Bar, Button } from "@ui5/webcomponents-react";

/** The process page's floating footer: Create quote and the move to the next step (pipelines spec §5.4;
 *  Move to ▾ for the rest is the title's). One Emphasized action: the quote when there is one, else the
 *  next step. It rises in / drops out (global.css). */
export function ProcessFooter({ shown, onGone, quote, next }: {
  /** confire-footer-in/-out (global.css): rises in while shown, drops out — then `onGone` unmounts it */
  shown: boolean;
  onGone: () => void;
  quote: null | { text: string; pending: boolean; onClick: () => void };
  /** the move into the step right after this one, when it is a custom one */
  next: null | { text: string; disabled: boolean; onClick: () => void };
}) {
  // One control is not a toolbar (Bar's own rule); two are.
  return (
    <Bar design="FloatingFooter" accessibleRole={quote && next ? "Toolbar" : "None"}
      className={shown ? "confire-footer-in" : "confire-footer-out"}
      onAnimationEnd={(e) => { if (e.animationName === "confire-footer-out") onGone(); }}
      endContent={
        <>
          {quote ? <Button design="Emphasized" disabled={quote.pending} onClick={quote.onClick}>{quote.text}</Button> : null}
          {next ? <Button design={quote ? "Default" : "Emphasized"} disabled={next.disabled} onClick={next.onClick}>{next.text}</Button> : null}
        </>
      } />
  );
}
