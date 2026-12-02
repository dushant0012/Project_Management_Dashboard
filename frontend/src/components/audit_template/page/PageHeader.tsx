import { PanelTitle } from "../../products/PanelTitle";
import { OrdersPageTitle as ListingPageTitle } from "../../orders/OrdersToolbar";
import { Layers, Link2, ListChecks, Plus, RotateCcw, ShieldCheck } from "lucide-react";
import { SearchBox, ViewSwitch } from "../../task_management/ui";
import { BellMenu, type BellSection } from "../../task_management/NotificationBell";

export function PageHeader({ title, auditLabel, page, setPage, query, setQuery, bellSections, open, canEdit, onCreate }: {
  title: string; auditLabel?: string; page: "checks" | "connection";
  setPage: (page: "checks" | "connection") => void;
  query: string; setQuery: (query: string) => void;
  bellSections: BellSection[]; open: (id: number) => void;
  canEdit: boolean; onCreate: () => void;
}) { return (<div className="tm-top">
            <div className="tm-phead">
              <div>
                <PanelTitle className="tm-h1 max-lg:hidden">{title}</PanelTitle>
                <p className="tm-lead tm-lead-pills">
                  <span className="tm-lpill place"><ShieldCheck size={12} aria-hidden />{auditLabel ?? "Merchant Center"}</span>
                  <span className="tm-lpill"><Layers size={12} aria-hidden />All checks in one place</span>
                  <span className="tm-lpill"><RotateCcw size={12} aria-hidden />Update status as you go</span></p>
              </div>
              <div className="tm-row">
                {/* Search lives up here (as in Task Management) so the toolbar fits one row and the table gets the room. */}
                {page === "checks" && <span className="tm-hsearch [--page-search-width:220px]"><SearchBox value={query} onChange={setQuery} placeholder="Search audit checks, keywords, tools…" /></span>}
                <BellMenu seenKey="tdo.audit.bellSeen.v1" sections={bellSections} onOpen={(id) => { setPage("checks"); open(id); }} />
                <ViewSwitch label="Audit page" value={page} onChange={setPage} options={[
                  { key: "checks", label: "Checks", icon: <ListChecks size={15} /> },
                  { key: "connection", label: "Connection", icon: <Link2 size={15} /> },
                ]} />
                {canEdit && page === "checks" && <button type="button" className="tm-btn tm-cta" onClick={() => onCreate()}><Plus size={16} aria-hidden />New audit check</button>}
              </div>
            </div>
          </div>); }
