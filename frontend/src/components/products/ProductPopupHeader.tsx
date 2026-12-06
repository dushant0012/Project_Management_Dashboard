import { PopupHeader } from "../ui/PopupHeader";
import type { ReactNode } from "react";
import { Activity, ChevronRight, BarChart3, CheckSquare, ClipboardList, DollarSign, Folder, Layers, Link2, ListChecks, Package, ScanSearch, Shield, Tag } from "lucide-react";
import "../task_management/template.css";
import "./productPopup.css";

/** Product record chrome follows the Task Template popup's header and tab rhythm. */
export function ProductPopupHeader({ title, navigation, actions, image, context = "Products", kind, subtitle, review }: {
  title: string; navigation?: ReactNode; actions?: ReactNode; image?: ReactNode; context?: string; kind?: ReactNode; subtitle?: ReactNode;
  /** null hides the header's review chip (a page that has its own status). */
  review?: { kind: string; label: string } | null;
}) {
  return <PopupHeader navigation={navigation} actions={actions} image={image} subtitle={subtitle}
    crumbs={<><span className="h-2 w-2 rounded-sm bg-violet-500" /><span>{context}</span><ChevronRight size={12} aria-hidden /><span className="truncate">{title}</span></>}
    kind={kind ?? <span className="tm-pillbtn"><Package size={13} />Product</span>}
    title={<h2 className="tm-ttl" title={title}>{title}</h2>}
    review={review === null ? null : review ?? { kind: context, label: context.replace(/s$/, "") }} />;
}

export function ProductTabIcon({ label, icon }: { label: string; icon?: ReactNode }) {
  if (/^overview\b/i.test(label)) return <Layers size={14} aria-hidden />;
  if (icon) return icon;
  const Icon = /tag/i.test(label) ? Tag : /competitor/i.test(label) ? ScanSearch : /inventory/i.test(label) ? Package : /listing/i.test(label) ? ListChecks : /source/i.test(label) ? Link2 : /analytic/i.test(label) ? BarChart3 : /activity/i.test(label) ? Activity : /access/i.test(label) ? Shield : /price|cost/i.test(label) ? DollarSign : /file|sheet/i.test(label) ? Folder : /check/i.test(label) ? CheckSquare : /task|work|order/i.test(label) ? ClipboardList : Layers;
  return <Icon size={14} aria-hidden />;
}

export function ProductPopupTabs({ tabs, active, onChange, ariaLabel = "Product sections", children, idPrefix, panelId, wrap = false }: {
  tabs: { id: string; label: string; icon?: ReactNode; badge?: ReactNode }[];
  active: string; onChange: (id: string) => void;
  ariaLabel?: string; children?: ReactNode; idPrefix?: string; panelId?: string; wrap?: boolean;
}) {
  return <nav className={`tm-e product-popup-tabs${wrap ? " flex-wrap" : ""}`} role="tablist" aria-label={ariaLabel}>
    {tabs.map(tab => <button key={tab.id} id={idPrefix ? `${idPrefix}-${tab.id}` : undefined} aria-controls={panelId} type="button" role="tab" aria-selected={active === tab.id} onClick={() => onChange(tab.id)}
      onKeyDown={event => {
        const index = tabs.findIndex(item => item.id === tab.id);
        const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index - 1 + tabs.length) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
        if (next < 0) return;
        event.preventDefault(); onChange(tabs[next].id);
        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }}>
      <ProductTabIcon label={tab.label} icon={tab.icon} /><span>{tab.label}</span>{tab.badge != null && <span className="tm-n">{tab.badge}</span>}
    </button>)}
    {children}
  </nav>;
}
