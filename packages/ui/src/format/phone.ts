import { useSyncExternalStore } from "react";

/** A phone, by FlexibleColumnLayout's own one-column width (599px): where a list starts with its filter
 *  bar snapped and the desk shows one column. */
const PHONE = "(max-width: 599px)";

export function usePhone(): boolean {
  return useSyncExternalStore((cb) => {
    const m = window.matchMedia(PHONE);
    m.addEventListener("change", cb);
    return () => m.removeEventListener("change", cb);
  }, () => window.matchMedia(PHONE).matches);
}
