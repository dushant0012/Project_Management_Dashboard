/*
 * The secondary panel: a workspace's tabs with their sub-tabs. Behaves like Task
 * Management's left panel: a slim rail by default, hovering it opens the panel as a
 * flyout, the double arrow keeps it open, and below 1024px it is a drawer.
 */
import { useContext, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  Activity, AlertTriangle, BarChart2, Bot, Boxes, CalendarClock, ClipboardCheck, ClipboardList, Clock, FileText, Gavel, Headphones, History, Image, LayoutDashboard, LayoutTemplate,
  Mail, Megaphone, Network, PackageSearch, Palette, RotateCcw, ScanSearch, Search as SearchIcon, Settings, Share2, ShieldAlert, ShieldCheck, Star, TableProperties, Truck, UserPlus, Wrench, X,
  ChevronRight, ChevronsLeft, ChevronsRight, KeyRound, List, LogOut, Server, Trash2, Users, type LucideIcon,
} from "lucide-react";
import type { WorkspaceTab } from "./OrdersPage";
import { railTone, toneOf, NAV_ROW_ACTIVE, NAV_ROW_IDLE, NAV_RAIL_ACTIVE } from "../lib/railTones";
import { useNavBoxSlide } from "../lib/navBoxSlide";
import NavSearchModal, { NAV_REVEAL_EVENT, type NavSearchItem } from "./NavSearchModal";
import { dashboardIcon } from "../lib/dashboardMenuIcons";
import { prefetchDashboardPage } from "../lib/dashboardPages";
import { WorkspaceCatalogContext, type NestedSubtabs, type PublishedSubtabs } from "../lib/workspaceSubtabs";
import { usePinnedNavigation } from "../hooks/usePinnedNavigation";
import NavigationPinButton from "./NavigationPinButton";


/* Every tab gets its own icon, so the rail reads like the main sidebar. */
const TAB_ICONS: Record<string, LucideIcon> = {
  "/shipstation-exceptions": AlertTriangle, "/risky-orders": ShieldAlert, "/preorder-dashboard": CalendarClock, "/returns": RotateCcw,
  "/shipping-cost-control": Truck, "/orders/chargeback-risk": Gavel, "/pick-desk": PackageSearch, "/inventory-update": History, "/dropship-checker": ClipboardCheck, "/inventory/oos": Boxes,
  "/customer-master": UserPlus, "/connections": Network, "/settings": Settings, "/sop": ClipboardList, "/task-management": LayoutTemplate, "/viktor-logs": FileText,
  "/ai-assistant": Bot, "/productivity": BarChart2, "/tdo-sop": Clock, "/ads": Megaphone, "/seo": ScanSearch, "/klaviyo": Mail, "/content": FileText,
  "/social-media": Share2, "/reviews": Star, "/customer-service": Headphones, "/customers-support/new-customer-leads": UserPlus, "/product-errors": Wrench,
  "/products": Boxes, "/collection": LayoutTemplate, "/alt-tag": FileText, "/audit": ShieldCheck, "/designer": Palette, "/stylehub": Image,
  "/inventory/health": Activity, "/oos-health": Activity, "/order-shipping-health": Activity, "/customers-support/health": Headphones, "/listing-workspace/health": Activity,
};
const iconOf = (tab: WorkspaceTab): LucideIcon => TAB_ICONS[tab.path] || (tab.pageId ? TableProperties : tab.dashboard?.icon ? dashboardIcon(tab.dashboard.icon) : LayoutDashboard);
const isTabActive = (tab: WorkspaceTab, pathname: string) => pathname === tab.path || Boolean(tab.activePaths?.includes(pathname));
const ICON_BUTTON = "cursor-pointer rounded-md p-1.5 text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text";

/* Each person can drag the panel wider to read long tab and sub-tab names (like Task Management's panel).
   One width for every workspace, kept in this browser. */
const WIDTH_KEY = "tdo.workspace_panel.width.v1";
const WIDTH_DEFAULT = 210, WIDTH_MIN = 180, WIDTH_MAX = 420;
const fitWidth = (value: number) => Math.round(Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, value)));
const readWidth = () => { try { const v = Number(localStorage.getItem(WIDTH_KEY)); return v ? fitWidth(v) : WIDTH_DEFAULT; } catch { return WIDTH_DEFAULT; } };
const saveWidth = (value: number) => { try { localStorage.setItem(WIDTH_KEY, String(value)); } catch { /* not remembered */ } };

// Onboarding Tracker's worksheet sections (keys come from the sheet tab names): each its own icon and colour, like workspace tiles.
const FLAT_SECTIONS: Record<string, { icon: LucideIcon; tone: string }> = {
  people: { icon: Users, tone: "sky" }, access: { icon: KeyRound, tone: "amber" }, history: { icon: History, tone: "violet" }, systems: { icon: Server, tone: "indigo" },
  roles: { icon: ShieldCheck, tone: "emerald" }, offboarding_steps: { icon: LogOut, tone: "rose" }, settings: { icon: Settings, tone: "teal" }, lists: { icon: List, tone: "fuchsia" },
};

export default function WorkspacePanel({ title, icon, tabs, published, nested, drawer, onCloseDrawer }: {
  title: string; icon?: LucideIcon; tabs: WorkspaceTab[]; published: PublishedSubtabs | null; nested?: NestedSubtabs | null; drawer: boolean; onCloseDrawer: () => void;
}) {
  const { pathname, search: locationSearch } = useLocation();
  const nav = useNavigate();
  const botStyle = title === "Orders";
  // Onboarding Tracker is one page whose sheet tabs are its real sections: the panel title names it, and each
  // worksheet is a top-level row with its own icon (not nested under a single "Onboarding Tracker" row).
  const flatSubtabs = title === "Onboarding Tracker";
  const catalog = useContext(WorkspaceCatalogContext);
  const panelRef = useNavBoxSlide();
  const { pinnedIds, togglePin, orderPinnedFirst } = usePinnedNavigation("workspace.pinnedTabs");
  const orderedTabs = orderPinnedFirst(tabs, tab => tab.path);
  // Task Management brings its own panel, so this one is a rail on every visit there (even when arriving
  // from another tab of this workspace); » keeps it open for that visit. Other pages keep their own choice.
  const onTaskManagement = pathname.startsWith("/task-management");
  const [pinnedElsewhere, setPinnedElsewhere] = useState(true);
  const [pinnedInTasks, setPinnedInTasks] = useState(false);
  useEffect(() => { if (!onTaskManagement) setPinnedInTasks(false); }, [onTaskManagement]);
  const pinned = onTaskManagement ? pinnedInTasks : pinnedElsewhere;
  const [peek, setPeek] = useState(false);
  const [searching, setSearching] = useState(false);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [width, setWidth] = useState(readWidth);
  const changeWidth = (value: number) => { const next = fitWidth(value); setWidth(next); saveWidth(next); };
  // Drag the right edge. The page may be CSS-zoomed, so pointer px are scaled back to CSS px.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const el = event.currentTarget.previousElementSibling as HTMLElement | null; // the panel itself
    const zoom = el ? el.getBoundingClientRect().width / (el.offsetWidth || 1) || 1 : 1;
    const startX = event.clientX, startWidth = width;
    let latest = startWidth;
    const move = (e: PointerEvent) => { latest = fitWidth(startWidth + (e.clientX - startX) / zoom); setWidth(latest); };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      saveWidth(latest);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const pin = (value: boolean) => { window.clearTimeout(timer.current); (onTaskManagement ? setPinnedInTasks : setPinnedElsewhere)(value); setPeek(false); };

  // Keep an expanded panel open while the user interacts with the workspace.
  // A short wait each way, so a cursor passing over the rail does not flash the panel.
  const enter = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setPeek(true), 80); };
  const leave = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setPeek(false), 180); };

  // A search jump opens the panel on the destination for a moment, then it folds away again.
  useEffect(() => {
    const reveal = () => { window.clearTimeout(timer.current); setPeek(true); timer.current = window.setTimeout(() => setPeek(false), 2500); };
    window.addEventListener(NAV_REVEAL_EVENT, reveal);
    return () => window.removeEventListener(NAV_REVEAL_EVENT, reveal);
  }, []);

  // What the open page published is the truth; the catalog covers pages not open yet.
  const subtabsOf = (tab: WorkspaceTab) => orderPinnedFirst(
    published && isTabActive(tab, published.path) ? published.tabs : catalog?.(tab.path) ?? [],
    sub => `${tab.path}?tab=${encodeURIComponent(sub.key)}`,
  );
  const activeSubtab = published && published.path === pathname ? published.active : undefined;
  const urlSubtab = new URLSearchParams(locationSearch).get("tab");

  const items = useMemo<NavSearchItem[]>(() => tabs.flatMap(tab => [
    { id: tab.path, label: tab.label, crumbs: [title], to: tab.path, icon: iconOf(tab) },
    ...subtabsOf(tab).map(sub => ({ id: `${tab.path}?${sub.key}`, label: sub.label, crumbs: [title, tab.label], to: `${tab.path}?tab=${encodeURIComponent(sub.key)}`, icon: iconOf(tab) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]), [tabs, title, published, catalog]);

  const nestedFor = (key: string, active: boolean) => active && nested?.parent === key ? nested : null;
  const nestedOpen = (key: string) => folds[`category:${key}`] === true; // company standard: starts folded
  const nestedToggle = (key: string, label: string, parentOpen = true) => {
    const open = nestedOpen(key);
    return <button type="button" aria-label={`${open ? "Hide" : "Show"} ${label}`} aria-expanded={parentOpen && open}
      tabIndex={parentOpen ? undefined : -1} onClick={() => setFolds(prev => ({ ...prev, [`category:${key}`]: !open }))}
      className="grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md bg-dark-bg3 text-dark-text2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">
      <ChevronRight size={14} className={open ? "rotate-90" : undefined} aria-hidden />
    </button>;
  };
  const nestedList = (value: NestedSubtabs | null, label: string) => value && nestedOpen(value.parent) ? (
    <div role="group" aria-label={label} className="mb-1 ml-[18px] mt-0.5 flex flex-col gap-0.5 border-l border-dark-border pl-2">
      {value.tabs.map(category => (
        <button key={category.key} type="button" aria-current={value.active === category.key ? "page" : undefined}
          onClick={() => { close(); value.select(category.key); }}
          className={`flex min-h-8 min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-1 text-left text-[11px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${value.active === category.key ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}>
          <span className="min-w-0 flex-1 truncate" title={category.label}>{category.label}</span>
          {category.count !== undefined && <span className="shrink-0 tabular-nums text-dark-text3">{category.count}</span>}
        </button>
      ))}
    </div>
  ) : null;

  const close = () => { window.clearTimeout(timer.current); setPeek(false); onCloseDrawer(); };
  const panel = (floating: boolean) => (
    <aside ref={panelRef} aria-label={`${title} navigation`} aria-hidden={floating && !peek ? true : undefined} onMouseEnter={floating ? enter : undefined}
      style={{ width: drawer ? `min(${width}px, 86vw)` : width }}
      className={`flex flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden bg-dark-bg2 px-2 pb-4 ${floating
        ? `absolute bottom-2 left-[64px] top-2 rounded-md border border-dark-border shadow-2xl transition-[opacity,transform,visibility] duration-200 ease-out motion-reduce:transition-none ${peek ? "visible translate-x-0 opacity-100" : "invisible -translate-x-2 opacity-0"}`
        : "h-full shrink-0 border-r border-dark-border"}`}>
      <div className="flex items-center gap-2 pb-2 pl-2 pt-3">
        <span className="mr-auto truncate text-xs font-semibold text-dark-text">{title}</span>
        <span className="flex shrink-0 items-center gap-0.5">
          {drawer
            ? <button type="button" onClick={onCloseDrawer} aria-label="Close menu" className={ICON_BUTTON}><X size={15} /></button>
            : <button type="button" onClick={() => pin(!pinned)} aria-label={pinned ? "Collapse panel" : "Keep panel open"} title={pinned ? "Collapse panel" : "Keep panel open"} className={ICON_BUTTON}>{pinned ? <ChevronsLeft size={15} /> : <ChevronsRight size={15} />}</button>}
        </span>
      </div>
      <button type="button" onClick={() => setSearching(true)} aria-label={`Search ${title}`} title="Search" className="mb-2 flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-md border border-dark-border bg-dark-bg3/40 px-2.5 py-1.5 text-xs text-dark-text3 transition-colors duration-150 hover:border-dark-border2 hover:text-dark-text2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"><SearchIcon size={12} aria-hidden />Search...</button>
      {orderedTabs.map(tab => {
        const Icon = iconOf(tab);
        const tone = railTone(tab.path);
        const active = isTabActive(tab, pathname);
        const subtabs = subtabsOf(tab);
        const open = subtabs.length > 0 && (folds[tab.path] ?? false);
        const tile = <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${tone.pill}`}><Icon size={15} className={tone.icon} aria-hidden /></span>;
        if (flatSubtabs && subtabs.length > 0) return <div key={tab.path} className="flex flex-col gap-0.5">
          {subtabs.map(sub => {
            const on = active && (activeSubtab ?? urlSubtab ?? subtabs[0].key) === sub.key;
            const id = `${tab.path}?tab=${encodeURIComponent(sub.key)}`;
            const section = FLAT_SECTIONS[sub.key];
            const SubIcon = section?.icon ?? TableProperties;
            const subTone = section ? toneOf(section.tone) : railTone(id);
            const filters = nestedFor(sub.key, on);
            const filterLabel = `${sub.label} filters`;
            return <div key={sub.key}>
              <div className={`group relative flex min-h-8 items-center gap-2 rounded-md border border-transparent px-2 py-1 transition-colors duration-150 ${on && !(filters?.active && nestedOpen(sub.key)) ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}>
                {filters
                  ? nestedToggle(sub.key, filterLabel)
                  : <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${subTone.pill}`}><SubIcon size={15} className={subTone.icon} aria-hidden /></span>}
                <button type="button" aria-current={on ? "page" : undefined} onClick={() => { setFolds(prev => ({ ...prev, [`category:${sub.key}`]: true })); close(); nav(id); }}
                  className={`min-w-0 flex-1 cursor-pointer truncate rounded-md text-left text-xs leading-5 focus-visible:outline-none focus-visible:underline ${on ? "font-medium" : "font-normal"}`}>{sub.label}</button>
                {sub.count !== undefined && <span className="text-xs tabular-nums text-dark-text3">{sub.count}</span>}
                <NavigationPinButton label={sub.label} pinned={pinnedIds.includes(id)} onClick={() => togglePin(id)} />
              </div>
              {nestedList(filters, filterLabel)}
            </div>;
          })}
        </div>;
        return <div key={tab.path}>
          <div className={`group relative flex min-h-8 items-center gap-2 rounded-md border px-2 py-1 transition-colors duration-150 border-transparent ${active && !subtabs.some(sub => sub.key === (activeSubtab ?? urlSubtab)) ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}>
            {subtabs.length > 0
              ? <button type="button" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} ${tab.label} sub-tabs`} onClick={() => setFolds(prev => ({ ...prev, [tab.path]: !open }))}
                className="relative h-6 w-6 shrink-0 cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">
                <span className="absolute inset-0 transition-[opacity,transform] duration-150 group-hover:scale-75 group-hover:opacity-0 group-focus-within:scale-75 group-focus-within:opacity-0 [@media(pointer:coarse)]:opacity-0">{tile}</span>
                <span className={`absolute inset-0 grid place-items-center rounded-md bg-dark-bg3 text-dark-text2 opacity-0 transition-[opacity,transform] duration-150 group-hover:opacity-100 group-focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100 ${open ? "rotate-90" : ""}`}><ChevronRight size={14} aria-hidden /></span>
              </button>
              : tile}
            <NavLink to={tab.activePaths?.includes(pathname) ? pathname : tab.path} onClick={close} aria-current={active ? "page" : undefined}
              onMouseEnter={() => prefetchDashboardPage(tab.dashboard?.component || (tab.pageId ? "CustomPageRenderer" : undefined))}
              className={`min-w-0 flex-1 cursor-pointer truncate rounded-md text-xs leading-5 transition-colors duration-150 focus-visible:outline-none focus-visible:underline ${active ? "font-medium" : "font-normal"}`}>
              {tab.label}
            </NavLink>
            {botStyle && subtabs.length > 0 && <span className="text-xs tabular-nums text-dark-text3">{subtabs.length}</span>}
            <NavigationPinButton label={tab.label} pinned={pinnedIds.includes(tab.path)} onClick={() => togglePin(tab.path)} />
            {tab.onDelete && <button type="button" onClick={tab.onDelete} aria-label={`Delete ${tab.label}`} title={`Delete ${tab.label}`} className="cursor-pointer rounded-md p-1 text-dark-text3 opacity-0 transition-opacity hover:text-red-500 focus-visible:opacity-100 group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100"><Trash2 size={12} /></button>}
          </div>
          {subtabs.length > 0 && <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
            <div className="min-h-0 overflow-hidden">
              <div className="mb-1 ml-[18px] mt-0.5 flex flex-col gap-0.5 border-l border-dark-border pl-2">
                {subtabs.map(sub => {
                  const on = active && (activeSubtab ?? urlSubtab) === sub.key;
                  const id = `${tab.path}?tab=${encodeURIComponent(sub.key)}`;
                  const categories = nestedFor(sub.key, on);
                  const categoryLabel = `${sub.label} categories`;
                  return <div key={sub.key}><div className="group relative flex items-center">
                    {categories && nestedToggle(sub.key, categoryLabel, open)}
                    <button type="button" tabIndex={open ? undefined : -1} aria-current={on ? "page" : undefined} onClick={() => { close(); nav(id); }}
                      className={`flex min-h-8 min-w-0 flex-1 items-center gap-3 cursor-pointer rounded-md py-1 pl-2 pr-7 text-left text-[11px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${on && !(categories?.active && open && nestedOpen(sub.key)) ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}><span className="min-w-0 flex-1 truncate">{sub.label}</span>{sub.count !== undefined && <span className="text-dark-text3 tabular-nums">{sub.count}</span>}</button>
                    <span className="absolute right-1"><NavigationPinButton label={sub.label} pinned={pinnedIds.includes(id)} onClick={() => togglePin(id)} tabIndex={open ? undefined : -1} /></span>
                  </div>{open && nestedList(categories, categoryLabel)}</div>;
                })}
              </div>
            </div>
          </div>}
        </div>;
      })}
    </aside>
  );

  const modal = searching && <NavSearchModal title={`Search ${title}`} items={items} onClose={() => setSearching(false)} />;

  if (drawer) return <>
    <div className="tdo-dialog-scrim fixed inset-0 z-[70] bg-black/30 lg:hidden" onClick={onCloseDrawer} aria-hidden />
    <div className="tdo-flyout-in fixed inset-y-0 left-0 z-[71] lg:hidden">{panel(false)}</div>
    {modal}
  </>;

  if (pinned) return <div data-workspace-panel className="relative z-50 hidden h-full lg:flex">
    {panel(false)}
    <div role="separator" aria-orientation="vertical" aria-label={`Resize ${title} panel`} tabIndex={0}
      aria-valuemin={WIDTH_MIN} aria-valuemax={WIDTH_MAX} aria-valuenow={width} title="Drag to resize, double-click to reset"
      onPointerDown={startResize} onDoubleClick={() => changeWidth(WIDTH_DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") { e.preventDefault(); changeWidth(width - 16); }
        if (e.key === "ArrowRight") { e.preventDefault(); changeWidth(width + 16); }
      }}
      className="group absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none focus-visible:outline-none">
      <span className="absolute inset-y-0 left-[3px] w-[2px] rounded-full bg-transparent transition-colors duration-150 group-hover:bg-dark-accent group-focus-visible:bg-dark-accent" aria-hidden />
    </div>
    {modal}
  </div>;

  return <div data-workspace-panel className="relative z-50 hidden shrink-0 lg:block" onMouseLeave={leave}>
    <nav aria-label={`${title} navigation (collapsed)`} onMouseEnter={enter} onFocus={enter} onClick={event => { if (!(event.target as HTMLElement).closest("a, button")) pin(true); }} className="flex h-full w-[60px] cursor-pointer flex-col items-center gap-2 overflow-y-auto border-r border-dark-border bg-dark-bg2 pb-3 pt-3 [scrollbar-width:none]">
      <button type="button" onClick={() => pin(true)} aria-label={`Keep ${title} panel open`} title="Keep panel open" className="grid h-8 w-9 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"><ChevronsRight size={16} /></button>
      <button type="button" onClick={() => setSearching(true)} aria-label={`Search ${title}`} title="Search" className="grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"><SearchIcon size={16} /></button>
      {orderedTabs.map(tab => {
        const Icon = iconOf(tab);
        const tone = railTone(tab.path);
        const active = isTabActive(tab, pathname);
        return <NavLink key={tab.path} to={tab.activePaths?.includes(pathname) ? pathname : tab.path} onClick={close} aria-label={tab.label}
          className={`grid h-[38px] w-[38px] shrink-0 cursor-pointer place-items-center rounded-md transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent hover:brightness-95 dark:hover:brightness-125 ${tone.pill} ${active ? NAV_RAIL_ACTIVE : ""}`}><Icon size={18} className={tone.icon} aria-hidden /></NavLink>;
      })}
    </nav>
    {panel(true)}
    {modal}
  </div>;
}
