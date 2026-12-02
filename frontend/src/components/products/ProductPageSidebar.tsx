import type { NestedSubtabs } from "../../lib/workspaceSubtabs";
import { useState } from "react";
import FlyoutNavigation from "../FlyoutNavigation";
import { useNavBoxSlide } from "../../lib/navBoxSlide";
import { railTone, NAV_ROW_ACTIVE, NAV_ROW_IDLE } from "../../lib/railTones";
import { Package, DollarSign, RefreshCw, Image as ImageIcon, Tags, Database, Link, LayoutGrid, Search, X, ChevronDown, ChevronRight } from "lucide-react";
import { usePinnedNavigation } from "../../hooks/usePinnedNavigation";
import NavigationPinButton from "../NavigationPinButton";

const icons = { all: Package, price: DollarSign, issues: RefreshCw, imageHealth: ImageIcon, customLabel: Tags, connectionSheet: Database, connection: Link };

/** Page navigation only; record dialog tabs keep their own layout. */
export default function ProductPageSidebar({ title, tabs, activeTab, onSelect, nested }: {
  title: string;
  tabs: readonly { key: string; label: string }[];
  activeTab?: string;
  nested?: NestedSubtabs | null;
  onSelect: (key: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [query, setQuery] = useState("");
  const panelRef = useNavBoxSlide();
  const { pinnedIds: pinnedTabs, togglePin, orderPinnedFirst } = usePinnedNavigation("products.pinnedTabs");
  const orderedTabs = orderPinnedFirst(tabs, tab => tab.key);
  const visibleTabs = orderedTabs.filter(tab => (tab.label.toLowerCase().includes(query.trim().toLowerCase()) || (nested?.parent === tab.key && nested.tabs.some(child => child.label.toLowerCase().includes(query.trim().toLowerCase())))));
  return (
    <FlyoutNavigation label={title} rail={open => orderedTabs.map(({ key, label }) => {
      const Icon = icons[key as keyof typeof icons] ?? LayoutGrid;
      const tone = railTone(`/products/${key}`);
      return <button key={key} type="button" title={label} aria-label={label} aria-current={activeTab === key ? "page" : undefined}
        onClick={() => { onSelect(key); open(); }}
        className={`mb-1 flex h-10 w-full items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-dark-accent ${tone.pill} ${activeTab === key ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}>
        <Icon size={18} className={tone.icon} />
      </button>;
    })}>
      <div className="relative mb-2">
        <Search size={12} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
        <input type="search" aria-label={`Search ${title} menu`} placeholder="Search..." value={query} onChange={event => setQuery(event.target.value)} className="h-8 w-full rounded-md border border-dark-border bg-dark-bg3/40 pl-8 pr-7 text-xs text-dark-text placeholder:text-dark-text3 focus:outline-none focus:ring-2 focus:ring-dark-accent" />
        {query && <button type="button" aria-label="Clear menu search" onClick={() => setQuery("")} className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-dark-text3 hover:text-dark-text"><X size={12} /></button>}
      </div>
      <nav ref={panelRef} aria-label="Product views" className="space-y-0.5">
        {visibleTabs.map(({ key, label }) => {
          const Icon = icons[key as keyof typeof icons] ?? LayoutGrid;
          const active = activeTab === key;
          const tone = railTone(`/products/${key}`);
          const pinned = pinnedTabs.includes(key);
          const children = active && nested?.parent === key ? nested : null;
          const expanded = Boolean(children && (!collapsed || query));
          const visibleChildren = children?.tabs.filter(child => !query || label.toLowerCase().includes(query.toLowerCase()) || child.label.toLowerCase().includes(query.toLowerCase())) ?? [];
          const selected = active && !(expanded && visibleChildren.some(child => child.key === children?.active));
          return (
            <div key={key}>
            <div className="group relative">
              <button type="button" onClick={() => { if (children) setCollapsed(value => !value); else { setCollapsed(false); onSelect(key); } }} aria-expanded={children ? expanded : undefined}
                aria-label={label} aria-current={selected ? "page" : undefined}
                className={`flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md pl-2 pr-8 py-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${selected ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}>
                <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${tone.pill}`}>{children ? (expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />) : <Icon size={15} className={tone.icon} />}</span>
                <span>{label}</span>
              </button>
              <span className="absolute right-1.5 top-1/2 -translate-y-1/2">
                <NavigationPinButton label={label} pinned={pinned} onClick={() => togglePin(key)} />
              </span>
            </div>
            {expanded && children && <div className="ml-5 mt-1 space-y-0.5 border-l border-dark-border pl-2" aria-label={`${label} categories`}>
              {visibleChildren.map(child => <button key={child.key} type="button" onClick={() => children.select(child.key)} aria-current={children.active === child.key ? "page" : undefined}
                className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs ${children.active === child.key ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}>
                <span className="min-w-0 flex-1 truncate" title={child.label}>{child.label}</span><span className="shrink-0 text-[10px] text-dark-text3">{child.count}</span>
              </button>)}
            </div>}
            </div>
          );
        })}
        {!visibleTabs.length && <p role="status" className="px-2 py-3 text-xs text-dark-text3">No matching menu items</p>}
      </nav>
    </FlyoutNavigation>
  );
}
