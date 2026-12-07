import { Bar, Button } from "@ui5/webcomponents-react";

/** The block page's floating footer: back to its quotation once the block is ready to quote. It rises in /
 *  drops out (global.css). */
export function ProcessFooter({ shown, onGone, done }: {
  /** confire-footer-in/-out (global.css): rises in while shown, drops out — then `onGone` unmounts it */
  shown: boolean;
  onGone: () => void;
  done: { text: string; pending: boolean; onClick: () => void };
}) {
  return (
    <Bar design="FloatingFooter"
      className={shown ? "confire-footer-in" : "confire-footer-out"}
      onAnimationEnd={(e) => { if (e.animationName === "confire-footer-out") onGone(); }}
      endContent={<Button design="Emphasized" disabled={done.pending} onClick={done.onClick}>{done.text}</Button>} />
  );
}
