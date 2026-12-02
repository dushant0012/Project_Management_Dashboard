import { Children, cloneElement, isValidElement, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Render above page headers, within the space between the live side rails. */
export function PageOverlay({ children }: { children: ReactNode }) {
  const overlays = Children.map(children, child => {
    if (!isValidElement<{ style?: CSSProperties }>(child)) return child;
    return cloneElement(child, {
      style: {
        left: "var(--tdo-sidebar-w, 60px)",
        right: "var(--tdo-right-panel-w, 0px)",
        ...child.props.style,
      },
    });
  });
  return createPortal(overlays, document.body);
}
