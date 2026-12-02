import { Children, Fragment, cloneElement, isValidElement, type ReactNode, type Ref } from "react";
import { usePageLoadingState } from "./PageLoadingBoundary";

interface TableLoadingBoundaryProps {
  loading: boolean;
  colSpan: number;
  skeleton: ReactNode;
  children?: ReactNode;
  rowRef?: Ref<HTMLTableRowElement>;
}

function revealRows(children: ReactNode): ReactNode {
  return Children.map(children, child => {
    if (!isValidElement<{ children?: ReactNode; className?: string }>(child)) return child;
    if (child.type === Fragment) return cloneElement(child, {}, revealRows(child.props.children));
    if (child.type !== "tr") return child;
    return cloneElement(child, { className: `${child.props.className || ""} tdo-page-data-reveal` });
  });
}

/** Keeps the shared loading clock mounted without inserting a div into tbody. */
export function TableLoadingBoundary({ loading, colSpan, skeleton, children, rowRef }: TableLoadingBoundaryProps) {
  const { phase, showSkeleton, showContent } = usePageLoadingState(loading);

  return <>
    {/* Keep scroll sentinels mounted without leaving an idle loader row. */}
    {(showSkeleton || rowRef) && <tr ref={rowRef} data-table-loading-row aria-hidden={!showSkeleton || undefined}>
      <td colSpan={colSpan} className="!border-0 !p-0" style={{ position: "relative", height: 0 }}>
        {showSkeleton && <div
          data-loading-phase={phase}
          className={`tdo-table-loading-skeleton ${phase === "leaving" ? "absolute inset-x-0 top-0 z-10 pointer-events-none" : ""}`}
        >
          <div className={phase === "leaving" ? "tdo-page-cell-skeleton !relative !p-0" : undefined}>{skeleton}</div>
        </div>}
      </td>
    </tr>}
    {showContent && (phase === "leaving" ? revealRows(children) : children)}
  </>;
}
