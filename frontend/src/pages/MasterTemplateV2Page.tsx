import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { BarChart3, Package, Users, BookOpen, ShoppingBag } from "lucide-react";
import { useV2Access } from "../v2/access/useV2Access";
import { MasterTemplate, type MasterConfig } from "../v2/templates/master/MasterTemplate";
import { MASTER_V2_PAGES } from "../v2/templates/master/sharedLook";
import { products } from "../v2/pages/products";
import { sales } from "../v2/pages/sales";
import { wholesale } from "../v2/pages/wholesale";
import { ordersConfig } from "../v2/pages/orders";
import { bookkeepingConfig } from "../v2/pages/bookkeeping";

const PANEL_ICONS = { sales: BarChart3, products: Package, wholesale: Users, bookkeeping: BookOpen, orders: ShoppingBag };

/** A working Master workspace. Each panel uses its real source and record tools. */
export default function MasterTemplateV2Page({ auth }: { auth: { canEdit: (section: string) => boolean } }) {
  const access = useV2Access();
  const [params, setParams] = useSearchParams();
  const available = MASTER_V2_PAGES.filter(page => access.canOpen(page.slug));
  const requested = params.get("panel") ?? "products";
  const selected = available.find(page => page.slug === requested) ?? available.find(page => page.slug === "products") ?? available[0];
  const canEdit = Boolean(selected && access.canEdit(selected.slug));
  const configs = useMemo<Record<string, MasterConfig>>(() => ({ products, sales, wholesale, orders: ordersConfig(canEdit), bookkeeping: bookkeepingConfig(canEdit) }), [canEdit]);
  if (!access.ready) return <p className="p-6" role="status">Loading panels...</p>;
  if (access.failed) return <p className="p-6 text-red-500" role="alert">Could not load panel access. Refresh to retry.</p>;
  if (!selected) return <p className="p-6">You need access to a New Dashboard Master panel to open this workspace.</p>;
  return <MasterTemplate key={selected.slug} config={configs[selected.slug]} canEdit={canEdit} masterEditor={{
    canEdit: auth.canEdit("products"),
    popupTabs: [...new Map<string, { id: string; label: string; desc: string }>([
      ...Object.values(configs).flatMap(config => config.popup.tabs.map(tab => [tab.key, { id: tab.key, label: tab.label, desc: `${tab.label} for records that support it` }] as const)),
      ...[["work", "Work"], ["analytics", "Analytics"], ["product-task-steps", "Subtasks"], ["product-task-checklist", "Checklist"], ["product-task-files", "Files & Sheets"], ["product-task-activity", "Activity"]].map(([id, label]) => [id, { id, label, desc: `${label} for this record` }] as const),
    ]).values()],
    panels: <nav className="v2-panel-nav" aria-label="Master Template V2 panels">
      {available.map(page => {
        const Icon = PANEL_ICONS[page.slug];
        return <button key={page.slug} type="button" aria-pressed={selected.slug === page.slug}
          onClick={() => setParams({ panel: page.slug })}>
          <Icon size={16} aria-hidden="true" /><span>{page.label}</span>
        </button>;
      })}
    </nav>,
  }} />;
}
