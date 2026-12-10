import type { ReactElement } from "react";
import { Bar } from "@ui5/webcomponents-react";

/** The configurator's floating footer while editing: Save and Cancel. It rises in / drops out (global.css). */
export function ProcessFooter({ shown, onGone, children }: {
  /** a floating footer rises in by itself (global.css); once not shown it drops out — then `onGone` unmounts it */
  shown: boolean;
  onGone: () => void;
  children: ReactElement | ReactElement[];
}) {
  return (
    <Bar design="FloatingFooter"
      className={shown ? undefined : "confire-footer-out"}
      onAnimationEnd={(e) => { if (e.animationName === "confire-footer-out") onGone(); }}
      endContent={children} />
  );
}
