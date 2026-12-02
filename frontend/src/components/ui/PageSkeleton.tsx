import { memo, type ReactNode } from "react";
import { Link2 } from "lucide-react";
import "./PageSkeleton.css";

export type SkeletonVariant = "table" | "cards" | "detail";
export type SkeletonCellKind = "sku" | "dropdown" | "link" | "text" | "empty" | "image" | "number" | "input" | "checkbox" | "pill" | "thumb" | "button" | "iconText";
export interface SkeletonColumn {
  key: string;
  label: string;
  kind: SkeletonCellKind;
  width?: number | string;
  /** Colour dropdown placeholders like PDP Process's multicolour pills; other pages stay neutral. */
  tinted?: boolean;
}
export interface PageSkeletonProps {
  name?: string;
  variant?: SkeletonVariant;
  columns?: SkeletonColumn[];
  rowHeight?: number;
  className?: string;
  skeletonKey?: string;
  tab?: string;
  contentOnly?: boolean;
  children?: ReactNode;
}

function seedValue(seed: string | number) {
  return Array.from(String(seed)).reduce((value, character) => (Math.imul(value, 31) + character.charCodeAt(0)) >>> 0, 17);
}

export const SkeletonCell = memo(function SkeletonCell({ kind = "text", seed = 0, empty = false, tinted = false }: { kind?: SkeletonCellKind; seed?: string | number; empty?: boolean; tinted?: boolean }) {
  const value = seedValue(seed);
  if (empty || kind === "empty") return <span aria-hidden="true" className="tdo-skeleton-dash" />;
  if (kind === "image" || kind === "thumb") return <span aria-hidden="true" className="tdo-skeleton-block" style={{ width: 36, height: 32 }} />;
  if (kind === "checkbox") return <span aria-hidden="true" className="tdo-skeleton-checkbox" />;
  if (kind === "input") return <span aria-hidden="true" className="tdo-skeleton-block" style={{ width: "94%", height: 28 }} />;
  if (kind === "number") return <span aria-hidden="true" className="tdo-skeleton-block ml-auto" style={{ width: 28 + value % 25, height: 7 }} />;
  if (kind === "sku") return <span aria-hidden="true" className="tdo-skeleton-block tdo-skeleton-sku" style={{ width: 60 + value % 31 }} />;
  if (kind === "dropdown" || kind === "pill") return <span aria-hidden="true" className={`tdo-skeleton-block tdo-skeleton-option${tinted ? ` tdo-skeleton-tone-${value % 4}` : ""}`} style={{ width: 64 + value % 47 }} />;
  if (kind === "button") return <span aria-hidden="true" className="tdo-skeleton-block tdo-skeleton-button" style={{ width: 92, height: 32 }} />;
  if (kind === "iconText") return <span aria-hidden="true" className="flex w-full items-center gap-3"><span className="tdo-skeleton-block shrink-0" style={{ width: 32, height: 32 }} /><span className="tdo-skeleton-block" style={{ width: `${45 + value % 35}%`, height: 9 }} /></span>;
  if (kind === "link") return <span aria-hidden="true" className="tdo-skeleton-block tdo-skeleton-link" style={{ width: 84 + value % 43 }}><Link2 size={11} /><span /></span>;
  return <span aria-hidden="true" className="tdo-skeleton-text"><span className="tdo-skeleton-block" style={{ width: `${40 + value % 46}%` }} />{value % 3 === 0 && <span className="tdo-skeleton-block" style={{ width: `${40 + (value >>> 3) % 30}%` }} />}</span>;
});

export default memo(function PageSkeleton({ name = "workspace", className = "", children }: PageSkeletonProps) {
  return <div role="status" aria-live="polite" aria-busy="true" className={"tdo-page-skeleton tdo-skeleton-surface " + className}>
    <span className="sr-only">Loading {name}</span>
    <div aria-hidden="true" className="tdo-skeleton-layout">{children}</div>
  </div>;
});
