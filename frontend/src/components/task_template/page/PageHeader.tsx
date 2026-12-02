import { PanelTitle } from "../../products/PanelTitle";
/* The page's top row: its title and where you are on the left; search, alerts and New task (the children) on the right. */
import type { ReactNode } from "react";
import { FolderOpen, PanelLeft } from "lucide-react";

export function PageHeader({ title, titleEnd, placeName, onShowPanel, children }: {
  title: string;
  /** Beside the title and its Status pill (Task Template's Customize, as on the Master Template). */
  titleEnd?: ReactNode;
  /** The open space or board, shown as the first pill. */
  placeName?: string;
  /** Phones and iPads: opens the spaces and lists drawer. */
  onShowPanel: () => void;
  children: ReactNode;
}) {
  return (
    <div className="tm-phead">
      <div className="tm-phead-l">
        <button type="button" className="tm-ibtn tm-sp-open" aria-label="Show spaces and lists" title="Show spaces and lists" onClick={onShowPanel}><PanelLeft size={18} /></button>
        <div>
          {titleEnd ? <div className="flex flex-wrap items-center gap-3"><PanelTitle className="tm-h1">{title}</PanelTitle>{titleEnd}</div> : <PanelTitle className="tm-h1">{title}</PanelTitle>}
          {placeName && <p className="tm-lead tm-lead-pills"><span className="tm-lpill place"><FolderOpen size={12} aria-hidden />{placeName}</span></p>}
        </div>
      </div>
      <div className="tm-row">{children}</div>
    </div>
  );
}
