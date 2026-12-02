import { useEffect, useId, useState, type ReactNode } from "react";
import { Info, Package } from "lucide-react";
import { Modal } from "../panel/Modal";
import { buttonClass } from "./presentation";

export type InventoryInfoSection = { title: string; icon?: ReactNode; fields: { label: string; value: ReactNode; wide?: boolean; kind?: "quantity" | "reference" }[] };

export function InventoryInfoGrid({ sections }: { sections: InventoryInfoSection[] }) {
  return <div className="inventory-info-sections">{sections.filter(section => section.fields.length > 0).map(section => <section key={section.title} className="inventory-info-section" data-info-section={section.title}>
    <h3><span className="inventory-info-section-icon" aria-hidden="true">{section.icon || <Info size={16} />}</span>{section.title}</h3><dl>{section.fields.map(field => <div key={field.label} data-field-kind={field.kind} className={field.wide ? "inventory-info-field is-wide" : "inventory-info-field"}>
      <dt>{field.label}</dt><dd>{field.value === "" || field.value == null || field.value === "Not recorded" ? <span className="inventory-info-empty">Not recorded</span> : field.value === "Unconfirmed" ? <span className="inventory-info-unconfirmed"><span aria-hidden="true" />Unconfirmed</span> : field.value}</dd>
    </div>)}</dl>
  </section>)}</div>;
}

export function InventoryRowDetails({ title, subtitle, recordKey, sections, onClose, actions, tabs = [], initialTab = "info", busy = false }: {
  title: string; subtitle: string; recordKey: string; sections: InventoryInfoSection[]; onClose: () => void; actions?: ReactNode;
  tabs?: { id: string; label: string; content: ReactNode }[]; initialTab?: string; busy?: boolean;
}) {
  const [active, setActive] = useState(initialTab);
  const [visited, setVisited] = useState(() => new Set(["info", initialTab]));
  const id = useId();
  const current = active === "info" || tabs.some(tab => tab.id === active) ? active : "info";
  useEffect(() => { setActive(initialTab); setVisited(new Set(["info", initialTab])); }, [recordKey, initialTab]);
  const activate = (tab: string) => { setActive(tab); setVisited(current => new Set(current).add(tab)); };
  return <Modal formDialog busy={busy} width={980} maxHeight="calc(100dvh - 48px)" ariaLabel={`${subtitle} details`} onClose={onClose}
    title={<span className="inventory-dialog-heading"><span className="inventory-dialog-symbol"><Package size={18} aria-hidden="true" /></span><span>{title}<small>{subtitle}</small></span></span>}
    toolbar={<nav className="inventory-dialog-tabs" role="tablist" aria-label={`${subtitle} sections`} onKeyDown={event => {
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]:not(:disabled)'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "ArrowRight" ? (index + 1) % buttons.length : event.key === "ArrowLeft" ? (index - 1 + buttons.length) % buttons.length : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : undefined;
      if (next !== undefined && buttons[next]) { event.preventDefault(); buttons[next].focus(); buttons[next].click(); }
    }}>
      {[{ id: "info", label: "Info" }, ...tabs].map(tab => <button type="button" key={tab.id} id={`${id}-${tab.id}`} role="tab" tabIndex={current === tab.id ? 0 : -1} disabled={busy} aria-selected={current === tab.id} aria-controls={`${id}-panel`} onClick={() => activate(tab.id)}>{tab.id === "info" && <Info size={13} aria-hidden="true" />}{tab.label}</button>)}
    </nav>}
    footer={<><span className="inventory-dialog-footer-note">{subtitle}</span><button type="button" className={buttonClass} disabled={busy} onClick={onClose}>Close</button></>}>
    <div className="inventory-dialog-content" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${current}`}>
      <div hidden={current !== "info"}><InventoryInfoGrid sections={sections} />{actions && <div className="inventory-dialog-actions">{actions}</div>}</div>
      {tabs.filter(tab => visited.has(tab.id)).map(tab => <div key={tab.id} hidden={current !== tab.id}>{tab.content}</div>)}
    </div>
  </Modal>;
}
