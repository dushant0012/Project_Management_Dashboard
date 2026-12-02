import { useTeamSearch, teamMatchesSearch } from "../teamAutomationFilters";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  Eye, Edit3, Search, X, Users, Lock, Check, ChevronDown, ChevronRight, 
  AlertTriangle, Undo2, UserMinus, LayoutDashboard, Activity, ShoppingBag, Wrench,
  Building2,
} from "lucide-react";
import { api } from "../../lib/api";
import { changedAccessRules, permissionSnapshot } from "../../lib/pageAccess";
import type { VisibilityUserRules } from "../../types";
import type { AdminUserOut, DepartmentOut } from "../../types/workOrders";
import { useDashboardMenu } from "../../context/DashboardMenuContext";
import { dashboardIcon } from "../../lib/dashboardMenuIcons";
import type { DashboardFeature } from "../../lib/dashboardMenu";
import { hasFeatureViewAccess, normalizeFeaturePermissions } from "../admin/SubPermissionsModal";

/* ── Workfolio › Access ────────────────────────────────────────
 * Deliberately shallow. Pick a category, see every dashboard in it, open one
 * to set who can reach it. Three things on screen, no counters to interpret
 * and nothing to hunt for — the earlier version stacked metrics, a page index
 * and department side-tabs on top of each other and buried the actual job.
 *
 * Two accents carry the whole screen: emerald reads "can open", indigo reads
 * "can change". Category hues appear only on the four tabs.
 */

/* Admin Control Panel is excluded on request — internal tooling, not a business
 * area anyone audits from here. */
const EXCLUDED_GROUPS = new Set(["Admin Control Panel"]);

type Category = { key: string; label: string; icon: React.ElementType; on: string; tile: string; hover: string };
const CATEGORIES: Category[] = [
  { key: "Core", label: "Core", icon: LayoutDashboard,
    on: "border-indigo-500/35 bg-indigo-500/12 text-indigo-400",
    tile: "border-indigo-500/30 bg-indigo-500/15 text-indigo-400",
    hover: "hover:border-indigo-500/25 hover:text-indigo-400" },
  { key: "Merchandising", label: "Merchandising", icon: ShoppingBag,
    on: "border-violet-500/35 bg-violet-500/12 text-violet-400",
    tile: "border-violet-500/30 bg-violet-500/15 text-violet-400",
    hover: "hover:border-violet-500/25 hover:text-violet-400" },
  { key: "Operations", label: "Operations", icon: Activity,
    on: "border-blue-500/35 bg-blue-500/12 text-blue-400",
    tile: "border-blue-500/30 bg-blue-500/15 text-blue-400",
    hover: "hover:border-blue-500/25 hover:text-blue-400" },
  { key: "Tool", label: "Tools", icon: Wrench,
    on: "border-amber-500/35 bg-amber-500/12 text-amber-400",
    tile: "border-amber-500/30 bg-amber-500/15 text-amber-400",
    hover: "hover:border-amber-500/25 hover:text-amber-400" },
];

const CATEGORY_FEATURES: Record<string, string> = {
  Core: "access_core", Merchandising: "access_merchandising",
  Operations: "access_operations", Tool: "access_tools",
};

type Level = "edit" | "view" | "none";
const levelOf = (u: VisibilityUserRules, key: string): Level => {
  const a = u.sections?.[key];
  if (a?.can_edit) return "edit";
  if (a?.can_view) return "view";
  return "none";
};

const PILL =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border " +
  "px-2.5 py-1 text-[10px] font-semibold leading-none";

/** Three plain choices. No jargon: an admin who has never seen the app should
 *  read these and know exactly what each one does. */
function AccessChoice({ level, locked, personName, pageName, onChange, canEdit = true }: {
  level: Level; locked?: boolean; personName: string; pageName: string;
  onChange: (level: Level) => void;
  canEdit?: boolean;
}) {
  if (locked) {
    return (
      <span className={`${PILL} border-violet-500/30 bg-violet-500/12 text-violet-400`}>
        <Lock size={10} /> Admin
      </span>
    );
  }
  const options: { value: Level; label: string; icon: React.ElementType; active: string }[] = [
    { value: "none", label: "None", icon: UserMinus, active: "border-dark-border2 bg-dark-bg3 text-dark-text" },
    { value: "view", label: "View", icon: Eye,   active: "border-emerald-500/40 bg-emerald-500/15 text-emerald-400" },
    { value: "edit", label: "Edit", icon: Edit3, active: "border-indigo-500/40 bg-indigo-500/15 text-indigo-400" },
  ];
  return (
    <div
      role="group"
      aria-label={`${pageName} access for ${personName}`}
      className="grid grid-cols-3 gap-1 rounded-lg border border-dark-border bg-dark-bg2/75 p-1"
    >
      {options.map(({ value, label, icon: Icon, active }) => {
        const selected = level === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={selected}
            disabled={!canEdit}
            onClick={() => { if (canEdit) onChange(value); }}
            className={`inline-flex min-h-7 items-center justify-center gap-1 rounded-md border px-2 text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
              selected ? `${active} font-bold` : "border-transparent text-dark-text3 hover:border-dark-border2 hover:bg-dark-bg3/50 hover:text-dark-text"
            }`}
          >
            <Icon size={10} /> {label}
          </button>
        );
      })}
    </div>
  );
}

/* One popup shared by every row rather than one per person: with a dozen
 * people on screen, per-row popups multiply the click-outside handling and the
 * ones near the bottom open off-screen. This renders once, anchored to
 * whichever pill was clicked.
 *
 * A native <select> was the first attempt. It cannot be themed — the browser
 * draws its own list — and with this many teams it needs a search box, which a
 * native select has no room for. */
function TeamPicker({ anchor, teams, current, onPick, onClose }: {
  /** The button the list belongs to. Null means closed. */
  anchor: HTMLElement | null;
  teams: DepartmentOut[];
  current: number | null;
  onPick: (id: number | null) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [pos, setPos] = useState<{ top: number; left: number; flip: boolean } | null>(null);
  const ref = React.useRef<HTMLDivElement>(null);

  const WIDTH = 240;
  const HEIGHT = 300;

  /* Measured against the viewport and rendered in a portal. An absolutely
     positioned list is clipped by the dialog's own `overflow-y-auto` — which
     is exactly what hid this picker on the lower rows — so it has to leave
     that subtree entirely. */
  const place = useCallback(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const roomBelow = window.innerHeight - r.bottom;
    const flip = roomBelow < HEIGHT && r.top > roomBelow;
    setPos({
      top: flip ? Math.max(8, r.top - HEIGHT - 6) : Math.min(r.bottom + 6, window.innerHeight - HEIGHT - 8),
      left: Math.min(Math.max(8, r.right - WIDTH), window.innerWidth - WIDTH - 8),
      flip,
    });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) { setPos(null); return; }
    setQ("");
    place();
    // Re-measure while the dialog behind it scrolls or the window changes.
    const onMove = () => place();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [anchor, place]);

  useEffect(() => {
    if (!anchor) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.contains(t)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchor, onClose]);

  if (!anchor || !pos) return null;
  const needle = q.trim().toLowerCase();
  const shown = needle ? teams.filter(t => t.name.toLowerCase().includes(needle)) : teams;

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="Choose a team"
      style={{ top: pos.top, left: pos.left, width: WIDTH, maxHeight: HEIGHT }}
      className="fixed z-[120] flex flex-col overflow-hidden rounded-lg border border-dark-border2 bg-dark-bg2 shadow-2xl"
    >
      <div className="shrink-0 border-b border-dark-border p-2">
        <div className="relative">
          <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input
            autoFocus
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="Find a team…"
            className="w-full rounded-md border border-dark-border bg-dark-bg3/40 py-1.5 pl-7 pr-2 text-[11px] text-dark-text placeholder:text-dark-text3 focus:border-indigo-500/50 focus:outline-none"
          />
        </div>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
        <button
          type="button"
          onClick={() => { onPick(null); onClose(); }}
          className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-dark-bg3/60 ${
            current == null ? "text-dark-text" : "text-dark-text3"
          }`}
        >
          No team
          {current == null && <Check size={12} className="shrink-0 text-indigo-400" />}
        </button>
        {shown.map(t => (
          <button
            key={t.id}
            type="button"
            onClick={() => { onPick(t.id); onClose(); }}
            className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-dark-bg3/60 ${
              current === t.id ? "font-semibold text-dark-text" : "text-dark-text2"
            }`}
          >
            <span className="truncate">{t.name}</span>
            {current === t.id && <Check size={12} className="shrink-0 text-indigo-400" />}
          </button>
        ))}
        {shown.length === 0 && (
          <p className="px-2.5 py-4 text-center text-[11px] text-dark-text3">No team matches.</p>
        )}
      </div>
    </div>,
    document.body
  );
}

/* ── Resizable popup ───────────────────────────────────────────
 * Same handle set and reset gesture as the Designer / Dropship Checker
 * dialogs: drag any of the eight edges or corners, double-click the header to
 * snap back. Mirrors `useResizablePopup` in DropshipCheckerPage.tsx, which
 * records that copying this hook is preferred over sharing it. */
const POPUP_MIN_W = 560;
const POPUP_MIN_H = 420;
const defaultPopupSize = () => ({
  w: Math.round(Math.min(1000, window.innerWidth * 0.92)),
  h: Math.round(window.innerHeight * 0.86),
});
type PopupDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const POPUP_HANDLES: { dir: PopupDir; className: string }[] = [
  { dir: "n",  className: "left-4 right-4 top-0 h-1.5 cursor-ns-resize" },
  { dir: "s",  className: "bottom-0 left-4 right-4 h-1.5 cursor-ns-resize" },
  { dir: "w",  className: "bottom-4 left-0 top-4 w-1.5 cursor-ew-resize" },
  { dir: "e",  className: "bottom-4 right-0 top-4 w-1.5 cursor-ew-resize" },
  { dir: "nw", className: "left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize" },
  { dir: "ne", className: "right-0 top-0 h-3.5 w-3.5 cursor-nesw-resize" },
  { dir: "sw", className: "bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize" },
  { dir: "se", className: "bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize" },
];

function useResizablePopup(enabled = true) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState(defaultPopupSize);
  const enabledRef = React.useRef(enabled);
  enabledRef.current = enabled;
  const cancelRef = React.useRef<(() => void) | null>(null);
  useEffect(() => {
    enabledRef.current = enabled;
    if (!enabled) cancelRef.current?.();
    return () => { enabledRef.current = false; cancelRef.current?.(); };
  }, [enabled]);

  const start = (event: React.MouseEvent, dir: PopupDir) => {
    if (!enabledRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const box = ref.current;
    if (!box) return;
    cancelRef.current?.();
    const startX = event.clientX;
    const startY = event.clientY;
    const { w: startW, h: startH } = size;
    /* A centred box grows from both sides at once, so a west or north drag
       counts double to keep the pointer on the edge it grabbed. */
    const dx = dir.includes("w") ? -2 : dir.includes("e") ? 2 : 0;
    const dy = dir.includes("n") ? -2 : dir.includes("s") ? 2 : 0;
    let next = { w: startW, h: startH };
    let frame = 0;
    const paint = () => {
      frame = 0;
      if (!enabledRef.current) return;
      box.style.width = `${next.w}px`;
      box.style.height = `${next.h}px`;
    };
    const onMove = (e: MouseEvent) => {
      if (!enabledRef.current) return;
      next = {
        w: Math.max(POPUP_MIN_W, Math.min(window.innerWidth - 24, startW + (e.clientX - startX) * dx)),
        h: Math.max(POPUP_MIN_H, Math.min(window.innerHeight - 24, startH + (e.clientY - startY) * dy)),
      };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const cleanup = () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      cancelRef.current = null;
    };
    const onUp = () => {
      cleanup();
      if (enabledRef.current) setSize(next);
    };
    cancelRef.current = cleanup;
    document.body.style.userSelect = "none";
    document.body.style.cursor = getComputedStyle(event.currentTarget as Element).cursor;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return { ref, size, start, reset: () => { if (enabledRef.current) setSize(defaultPopupSize()); } };
}

function EmptyState({ icon: Icon, title, sub, tone = "slate" }: {
  icon: React.ElementType; title: string; sub: string; tone?: "slate" | "red";
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className={`mb-4 flex h-12 w-12 items-center justify-center rounded-xl border ${
        tone === "red" ? "border-red-500/25 bg-red-500/10 text-red-400" : "border-dark-border2 bg-dark-bg3/50 text-dark-text3"
      }`}>
        <Icon className="h-5 w-5" />
      </div>
      <p className="text-[13px] font-semibold text-dark-text2">{title}</p>
      <p className="mt-1 max-w-md text-[11px] leading-relaxed text-dark-text3">{sub}</p>
    </div>
  );
}

interface Props {
  /** Passed through so the tab can tell an admin from everyone else. */
  isAdmin: boolean;
  canUseFeature?: (name: string) => boolean;
}

export default function WorkfolioAccessTab({ isAdmin, canUseFeature }: Props) {
  const { search: teamSearch } = useTeamSearch();
  const menu = useDashboardMenu();
  const accessRef = React.useRef({ isAdmin, canUseFeature });
  accessRef.current = { isAdmin, canUseFeature };
  const mountedRef = React.useRef(true);
  const loadVersionRef = React.useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; loadVersionRef.current += 1; };
  }, []);
  const canNow = useCallback((name: string) => !!name && mountedRef.current && accessRef.current.isAdmin
    && accessRef.current.canUseFeature?.("access") !== false
    && accessRef.current.canUseFeature?.(name) !== false, []);
  const canReadNow = useCallback(() => canNow("access") && CATEGORIES.some(item => canNow(CATEGORY_FEATURES[item.key])), [canNow]);
  const canAccess = isAdmin && canUseFeature?.("access") !== false;
  const canRead = canAccess && CATEGORIES.some(item => canUseFeature?.(CATEGORY_FEATURES[item.key]) !== false);
  const canPeople = canAccess && canUseFeature?.("access_people") !== false;
  const canEdit = canPeople && canUseFeature?.("access_edit") !== false;
  const canTeam = canEdit && canUseFeature?.("access_team") !== false;
  const [rules, setRules] = useState<VisibilityUserRules[] | null>(null);
  const [people, setPeople] = useState<AdminUserOut[]>([]);
  const [departments, setDepartments] = useState<DepartmentOut[]>([]);
  /* Team changes are staged like access changes so one Save button covers
     both. Writing them straight through would mean half this screen saves
     instantly and half waits — the kind of split that gets people caught out. */
  const [pendingDept, setPendingDept] = useState<Record<number, number | null>>({});
  const [baseline, setBaseline] = useState("");
  const [catalog, setCatalog] = useState<{ sections: string[]; view_fields: Record<string, string[]> } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);

  const [requestedCategory, setCategory] = useState("Core");
  /** Which dashboard's people list is open. One at a time, on purpose. */
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  /** Which person's team popup is open. One at a time. */
  const [teamPicker, setTeamPicker] = useState<{ userId: number; el: HTMLElement } | null>(null);
  const popup = useResizablePopup(canPeople && Boolean(openKey));
  const featureDefinitions = useMemo(() => {
    const definitions = new Map<string, Map<string, DashboardFeature>>();
    for (const item of menu.dashboards) {
      if (!item.section) continue;
      const features = definitions.get(item.section) || new Map<string, DashboardFeature>();
      for (const feature of item.features || []) features.set(feature.key, feature);
      definitions.set(item.section, features);
    }
    return Object.fromEntries([...definitions].map(([section, features]) => [section, [...features.values()]]));
  }, [menu.dashboards]);
  const liveSectionKeys = useMemo(() => new Set([
    ...menu.dashboards.filter(item => !item.admin_only).flatMap(item => [
      ...item.access_sections, ...(item.section ? [item.section] : []),
    ]),
    ...menu.capabilities.map(item => item.section),
  ]), [menu.dashboards, menu.capabilities]);

  const sections = useMemo(() => {
    const seen = new Set<string>();
    return menu.dashboards.filter(item => {
      if (!item.section || !item.enabled || !item.navigation || item.admin_only ||
          item.group.toLowerCase() === "admin control panel" || !catalog?.sections.includes(item.section) || seen.has(item.section)) return false;
      seen.add(item.section);
      return true;
    }).map(item => ({ key: item.section!, label: item.label, description: item.description,
      group: item.group, icon: dashboardIcon(item.icon) }));
  }, [menu.dashboards, catalog]);
  const categories = CATEGORIES.filter(item => canAccess && canUseFeature?.(CATEGORY_FEATURES[item.key]) !== false
    && sections.some(section => section.group === item.key));
  const category = categories.some(item => item.key === requestedCategory) ? requestedCategory : categories[0]?.key;
  const sourceSignature = `${isAdmin}:${category || ""}:${["access", "access_people", "access_team", "access_edit", ...Object.values(CATEGORY_FEATURES)].map(name => canUseFeature?.(name) !== false).join(":")}`;
  const sourceRef = React.useRef(sourceSignature);
  sourceRef.current = sourceSignature;
  const categoryRef = React.useRef(category);
  categoryRef.current = category;
  const canPeopleNow = () => canNow("access_people") && !!categoryRef.current && canNow(CATEGORY_FEATURES[categoryRef.current]);
  const canEditNow = () => canPeopleNow() && canNow("access_edit");
  const canTeamNow = () => canEditNow() && canNow("access_team");
  const pages = useMemo(() => sections.filter(s => s.group === category && teamMatchesSearch(teamSearch, s.label, s.description)), [sections, category, teamSearch]);

  const load = useCallback(async () => {
    if (!canReadNow()) return;
    const version = ++loadVersionRef.current;
    setLoading(true);
    try {
      const [v, directory, depts, permissions] = await Promise.all([
        api.getVisibility() as Promise<VisibilityUserRules[]>,
        api.admin.users.list(),
        api.admin.departments.list(),
        api.getPermissionCatalog(),
      ]);
      if (!canReadNow() || version !== loadVersionRef.current) return;
      setRules(v);
      setPeople(directory as AdminUserOut[]);
      setDepartments(depts as DepartmentOut[]);
      setCatalog(permissions);
      setPendingDept({});
      setBaseline(JSON.stringify(v));
      setError(null);
    } catch (e: unknown) {
      if (canReadNow() && version === loadVersionRef.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (canReadNow() && version === loadVersionRef.current) setLoading(false);
    }
  }, [canReadNow]);

  useEffect(() => {
    if (!canRead) {
      loadVersionRef.current += 1;
      setLoading(false); setRules(null); setPeople([]); setDepartments([]); setCatalog(null);
      setBaseline(""); setPendingDept({}); setOpenKey(null); setTeamPicker(null);
      return;
    }
    void load();
    return () => { loadVersionRef.current += 1; };
  }, [canRead, load]);
  useEffect(() => { if (category && category !== requestedCategory) setCategory(category); }, [category, requestedCategory]);
  useEffect(() => {
    if (!canPeople) { setOpenKey(null); setTeamPicker(null); }
    if (!canTeam) { setTeamPicker(null); setPendingDept({}); }
    if (!canEdit && baseline) { setRules(JSON.parse(baseline) as VisibilityUserRules[]); setPendingDept({}); }
  }, [canPeople, canEdit, canTeam, baseline]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);
  // Switching category closes whatever was open, so the list never reopens
  // something from a different tab.
  useEffect(() => { setOpenKey(null); setQuery(""); setTeamPicker(null); }, [category]);
  useEffect(() => {
    if (!openKey) return;
    setQuery("");
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !teamPicker) setOpenKey(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openKey, teamPicker]);

  const personById = useMemo(() => {
    const map = new Map<number, AdminUserOut>();
    people.forEach(p => map.set(p.id, p));
    return map;
  }, [people]);

  const accessDirty = rules !== null && JSON.stringify(rules) !== baseline;
  const deptDirty = Object.keys(pendingDept).length > 0;
  const dirty = accessDirty || deptDirty;

  /** The team a person will be in once saved — the staged value if there is
   *  one, otherwise what the directory currently says. */
  const teamOf = useCallback((userId: number): number | null => {
    if (userId in pendingDept) return pendingDept[userId];
    return personById.get(userId)?.department_id ?? null;
  }, [pendingDept, personById]);

  const teamNameOf = useCallback((userId: number) => {
    const id = (userId in pendingDept) ? pendingDept[userId] : (personById.get(userId)?.department_id ?? null);
    return departments.find(d => d.id === id)?.name ?? "No team";
  }, [pendingDept, personById, departments]);

  const setTeam = (userId: number, departmentId: number | null) => {
    if (saving || !canTeamNow()) return;
    setPendingDept(prev => {
      const original = personById.get(userId)?.department_id ?? null;
      const next = { ...prev };
      // Selecting the value it already had clears the pending entry, so the
      // Save bar disappears when nothing is actually different.
      if (departmentId === original) delete next[userId];
      else next[userId] = departmentId;
      return next;
    });
  };

  const accessAtLevel = (access: object, key: string, level: Level) => {
    const next = { ...permissionSnapshot(access), can_view: level !== "none", can_edit: level === "edit" };
    for (const field of Object.keys(next)) {
      if (field === "can_view" || field === "can_edit") continue;
      if (level === "none" || (level === "view" && !field.startsWith("can_sub_view_") && !catalog?.view_fields[key]?.includes(field))) {
        next[field] = false;
      }
    }
    const features = featureDefinitions[key] || [];
    for (const feature of features) next[feature.key] = level !== "none" && (feature.access === "view" || level === "edit");
    return normalizeFeaturePermissions(next, features);
  };

  const featureViewSections = useMemo(() => {
    const sources: Record<string, string[]> = {};
    for (const dashboard of menu.dashboards) {
      if (!dashboard.section || !dashboard.features?.length) continue;
      sources[dashboard.section] = [...new Set([...(sources[dashboard.section] || []), dashboard.section, ...dashboard.access_sections])];
    }
    return sources;
  }, [menu.dashboards]);

  const featureSnapshot = (users: VisibilityUserRules[]) => users.map(user => ({
    ...user,
    sections: Object.fromEntries(Object.entries(user.sections).map(([section, access]) => [
      section, normalizeFeaturePermissions(access, featureDefinitions[section] || [], hasFeatureViewAccess(section, user.sections, featureViewSections)),
    ])),
  }));

  const setLevel = (userId: number, key: string, level: Level) => {
    if (saving || !canEditNow() || !sections.some(section => section.key === key && canNow(CATEGORY_FEATURES[section.group]))) return;
    setRules(prev => (prev || []).map(u => {
      if (u.user_id !== userId || u.role === "admin") return u;
      const cur = u.sections[key] || { can_view: false, can_edit: false };
      return { ...u, sections: { ...u.sections, [key]: accessAtLevel(cur, key, level) } };
    }));
  };

  const bulk = (userIds: number[], key: string, level: Level) => {
    if (saving || !canEditNow() || !sections.some(section => section.key === key && canNow(CATEGORY_FEATURES[section.group]))) return;
    const idSet = new Set(userIds);
    setRules(prev => (prev || []).map(u => {
      if (!idSet.has(u.user_id) || u.role === "admin") return u;
      const cur = u.sections[key] || { can_view: false, can_edit: false };
      return { ...u, sections: { ...u.sections, [key]: accessAtLevel(cur, key, level) } };
    }));
  };

  async function save() {
    if (!rules || !catalog || saving || !canEditNow()) return;
    const source = sourceRef.current;
    const canContinue = () => canEditNow() && sourceRef.current === source;
    setSaving(true);
    let committed = false;
    try {
      const submitted = featureSnapshot(rules);
      let previous = featureSnapshot(JSON.parse(baseline) as VisibilityUserRules[]);
      const writable = new Set(sections.filter(section => canNow(CATEGORY_FEATURES[section.group])).map(section => section.key));
      const currentCatalog = catalog.sections.filter(section => liveSectionKeys.has(section));
      // Each person's team and access commit together. Advance only successful
      // snapshots so a later person's failure leaves the remaining draft usable.
      for (const [id, departmentId] of Object.entries(pendingDept)) {
        if (!canContinue() || !canTeamNow()) return;
        const userId = Number(id);
        const current = submitted.find(user => user.user_id === userId);
        const before = previous.find(user => user.user_id === userId);
        const beforePerson = people.find(person => person.id === userId);
        if (!current || !before || !beforePerson) throw new Error("Reload access before changing this team.");
        const saved = { ...current, sections: { ...current.sections } };
        for (const section of currentCatalog) if (!writable.has(section)) saved.sections[section] = before.sections[section];
        const visibility_rules = currentCatalog.map(section => ({
          user_id: userId, section, ...permissionSnapshot(saved.sections[section]),
          expected_previous: permissionSnapshot(before.sections[section]),
        }));
        const updated = await api.admin.users.update(userId, {
          department_id: departmentId,
          expected_department_id: beforePerson.department_id ?? null,
          visibility_rules,
        }) as AdminUserOut;
        committed = true;
        if (!canContinue() || !canTeamNow()) return;
        previous = previous.map(user => user.user_id === userId ? saved : user);
        setBaseline(JSON.stringify(previous));
        setPeople(all => all.map(person => person.id === userId ? updated : person));
        setPendingDept(all => { const next = { ...all }; delete next[userId]; return next; });
      }
      const payload = changedAccessRules(submitted, previous, [...writable]);
      if (payload.length) {
        if (!canContinue()) return;
        await api.updateVisibility(payload);
        committed = true;
        if (!canContinue()) return;
        previous = previous.map(user => ({
          ...user,
          sections: { ...user.sections, ...Object.fromEntries(payload.filter(rule => rule.user_id === user.user_id).map(rule =>
            [rule.section, submitted.find(item => item.user_id === user.user_id)!.sections[rule.section]])) },
        }));
      }
      if (!canContinue()) return;
      setRules(submitted);
      setBaseline(JSON.stringify(previous));
      setToast({ msg: committed ? "Saved" : "No available access changes to save", ok: true });
    } catch (e: unknown) {
      if (canContinue()) setToast({ msg: e instanceof Error ? e.message : String(e), ok: false });
    } finally {
      if (committed) window.dispatchEvent(new CustomEvent("tdo:access-updated"));
      if (mountedRef.current) setSaving(false);
    }
  }

  /* One rule for "is this account switched on". The visibility payload carries
   * `is_active` itself; the admin directory is the fallback, and an account
   * neither source knows about counts as active — the same NULL-means-active
   * rule the login path uses, so Workfolio and Settings cannot disagree.
   * Switched-off people are left out entirely here: they cannot sign in, so
   * showing them would only pad the lists. */
  const isAccountActive = useCallback((u: VisibilityUserRules) => {
    if (typeof u.is_active === "boolean") return u.is_active;
    const profile = personById.get(u.user_id);
    return profile ? profile.is_active : true;
  }, [personById]);

  const staff = useMemo(
    () => (rules || []).filter(u => isAccountActive(u)),
    [rules, isAccountActive]
  );

  const countFor = useCallback((key: string) => {
    const eligible = staff.filter(u => u.role !== "admin");
    return {
      granted: eligible.filter(u => levelOf(u, key) !== "none").length,
      total: eligible.length,
    };
  }, [staff]);

  const roster = useMemo(() => {
    if (!openKey) return [];
    const q = query.trim().toLowerCase();
    return staff
      .filter(u => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
      .map(u => ({ u, admin: u.role === "admin", level: levelOf(u, openKey) }))
      .sort((a, b) => {
        const rank = (x: typeof a) => (x.admin ? 0 : x.level === "edit" ? 1 : x.level === "view" ? 2 : 3);
        return rank(a) - rank(b) || a.u.name.localeCompare(b.u.name);
      });
  }, [openKey, staff, query]);


  /** The popup's people, grouped by the team they belong to — access is decided
   *  per team in practice, so the list is organised the same way. */
  const groupedRoster = useMemo(() => {
    const by = new Map<string, typeof roster>();
    roster.forEach(r => {
      const team = r.admin ? "Administrators" : teamNameOf(r.u.user_id);
      if (!by.has(team)) by.set(team, []);
      by.get(team)!.push(r);
    });
    return Array.from(by.entries())
      .map(([team, members]) => ({ team, members }))
      .sort((a, b) => {
        // Admins first, people with no team last, the rest alphabetical.
        const rank = (n: string) => (n === "Administrators" ? 0 : n === "No team" ? 2 : 1);
        return rank(a.team) - rank(b.team) || a.team.localeCompare(b.team);
      });
  }, [roster, teamNameOf]);

  const openPage = canPeople && category && openKey ? pages.find(p => p.key === openKey) || null : null;
  useEffect(() => { if (!openKey) setTeamPicker(null); }, [openKey]);
  const openGranted = openPage ? countFor(openPage.key).granted : 0;
  const openEligibleIds = staff.filter(u => u.role !== "admin").map(u => u.user_id);

  // ── Guards ──────────────────────────────────────────────────
  if (!isAdmin) {
    return <div className="rounded-xl border border-dark-border bg-dark-bg2/40">
      <EmptyState icon={Lock} title="Admins only" sub="Only administrators can see who has access to what." />
    </div>;
  }
  if (!canAccess || !canRead) {
    return <div className="rounded-xl border border-dark-border bg-dark-bg2/40">
      <EmptyState icon={Lock} title="No access categories available" sub="No Workfolio access categories are enabled for your account." />
    </div>;
  }
  if (loading) {
    return <PageLoadingBoundary compact loading={!!(loading)} skeleton={(
      <BodySkeleton name="Workfolio Access" kind="list" avatar rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }
  if (error) {
    return <PageLoadingBoundary compact loading={!!(loading)} skeleton={(
      <BodySkeleton name="Workfolio Access" kind="list" avatar rows={4} />
    )}>{<div className="rounded-xl border border-dark-border bg-dark-bg2/40">
      <EmptyState icon={AlertTriangle} tone="red" title="Could not load access information" sub={error} />
    </div>}</PageLoadingBoundary>;
  }

  const activeCat = categories.find(c => c.key === category) || CATEGORIES[0];

  return <PageLoadingBoundary compact loading={!!(loading)} skeleton={(
      <BodySkeleton name="Workfolio Access" kind="list" avatar rows={4} />
    )}>{(
    <div className="space-y-4">
      {toast && (
        <div className={`rounded-lg border px-3 py-2 text-[11px] font-semibold ${
          toast.ok ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                   : "border-red-500/30 bg-red-500/10 text-red-400"
        }`}>{toast.msg}</div>
      )}

      {/* ── Step 1: pick a category ── */}
      <div className="flex flex-wrap gap-2">
        {categories.map(c => {
          const on = category === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => { if (canNow(CATEGORY_FEATURES[c.key])) setCategory(c.key); }}
              aria-current={on ? "page" : undefined}
              className={`inline-flex shrink-0 items-center gap-2 rounded-md border px-3 py-2 transition-colors duration-200 ${
                on ? c.on : `border-dark-border bg-dark-bg2/40 text-dark-text3 ${c.hover}`
              }`}
            >
              <c.icon className="h-3.5 w-3.5 shrink-0" />
              <span className="text-[10px] font-bold uppercase tracking-[0.09em]">{c.label}</span>
            </button>
          );
        })}
      </div>

      {/* ── Step 2: every dashboard in that category, listed at once ──
          Opening a category shows all of its pages immediately; opening one
          page shows its people. Only one page is open at a time. */}
      {pages.length === 0 ? (
        <div className="rounded-xl border border-dark-border bg-dark-bg2/40">
          <EmptyState icon={LayoutDashboard} title="Nothing in this group" sub="No dashboards are filed under this category." />
        </div>
      ) : (
        <div className="space-y-2">
          {pages.map(page => {
            const { granted } = countFor(page.key);

            return (
              <div key={page.key} className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2/40 transition-colors hover:border-dark-border2">
                {/* The row only opens the popup — the people live in there. */}
                <button
                  type="button"
                  disabled={!canPeople}
                  onClick={() => { if (canPeopleNow() && canNow(CATEGORY_FEATURES[page.group])) setOpenKey(page.key); }}
                  aria-haspopup="dialog"
                  className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-dark-bg3/25"
                >
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${activeCat.tile}`}>
                    <page.icon size={13} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-dark-text">{page.label}</span>
                  <span className={`shrink-0 rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-[0.09em] ${
                    granted === 0
                      ? "border-dark-border2 bg-dark-bg3/60 text-dark-text3"
                      : "border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
                  }`}>
                    {granted === 0 ? "No one" : `${granted} ${granted === 1 ? "person" : "people"}`}
                  </span>
                  <ChevronRight size={15} className="shrink-0 text-dark-text3" />
                </button>
              </div>
            );
          })}
        </div>
      )}


      {/* ── The dashboard's people, in a popup ──
          Grouped by team, because access is granted per team in practice —
          seeing Merchandising's five people together is the question being
          asked, not a flat alphabetical list. */}
      {openPage && createPortal(
        <div
          style={{ left: "var(--tdo-sidebar-w, 60px)" }}
          className="tdo-dialog-scrim fixed bottom-0 right-0 top-0 z-[100] flex items-center justify-center bg-black/50 p-4"
          onClick={e => { if (e.target === e.currentTarget) setOpenKey(null); }}
        >
          <div
            ref={popup.ref}
            role="dialog"
            aria-modal="true"
            aria-label={`Who can use ${openPage.label}`}
            onClick={e => e.stopPropagation()}
            style={{ width: popup.size.w, height: popup.size.h, maxWidth: "100%", maxHeight: "100%" }}
            className="relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-dark-border2 bg-dark-bg2 shadow-2xl"
          >
            {POPUP_HANDLES.map(h => (
              <div key={h.dir} onMouseDown={e => popup.start(e, h.dir)} className={`absolute z-30 ${h.className}`} />
            ))}

            {/* Header — double-click to reset the size. */}
            <div
              onDoubleClick={popup.reset}
              title="Double-click to reset size"
              className="flex shrink-0 cursor-default select-none items-center gap-3 border-b border-dark-border bg-dark-bg3/30 px-5 py-3.5">
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${activeCat.tile}`}>
                <openPage.icon size={15} />
              </span>
              <h3 className="min-w-0 flex-1 truncate text-[13px] font-bold text-dark-text">{openPage.label}</h3>
              <span className="shrink-0 text-[11px] text-dark-text3">
                {openGranted === 0 ? "No one has access" : `${openGranted} ${openGranted === 1 ? "person has" : "people have"} access`}
              </span>
              <button
                onClick={() => setOpenKey(null)}
                aria-label="Close"
                className="shrink-0 rounded-lg p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"
              >
                <X size={15} />
              </button>
            </div>

            {/* Controls */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-dark-border px-5 py-2.5">
              <div className="relative min-w-0 flex-1 sm:max-w-[240px]">
                <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder="Find a person…"
                  className="w-full rounded-lg border border-dark-border bg-dark-bg3/40 py-2 pl-8 pr-8 text-[11px] text-dark-text placeholder:text-dark-text3 transition-colors focus:border-indigo-500/50 focus:outline-none"
                />
                {query && (
                  <button onClick={() => setQuery("")} aria-label="Clear"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text">
                    <X size={11} />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={!canEdit || saving}
                  onClick={() => bulk(openEligibleIds, openPage.key, "view")}
                  title={`Give everyone View access to ${openPage.label}`}
                  className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-400 transition-colors hover:bg-emerald-500/18"
                >
                  View all
                </button>
                <button
                  disabled={!canEdit || saving}
                  onClick={() => bulk(openEligibleIds, openPage.key, "edit")}
                  title={`Give everyone Edit access to ${openPage.label}`}
                  className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400 transition-colors hover:bg-indigo-500/18"
                >
                  Edit all
                </button>
                <button
                  disabled={!canEdit || saving}
                  onClick={() => bulk(openEligibleIds, openPage.key, "none")}
                  title={`Remove everyone's access to ${openPage.label}`}
                  className="rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-red-400 transition-colors hover:bg-red-500/18"
                >
                  Clear
                </button>
              </div>
            </div>

            {/* People, by team */}
            <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {groupedRoster.length === 0 ? (
                <p className="px-5 py-10 text-center text-[11px] text-dark-text3">Nobody matches that search.</p>
              ) : groupedRoster.map(({ team, members }) => (
                <div key={team}>
                  <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-dark-border bg-dark-bg2 px-5 py-2.5">
                    <span className="rounded-md border border-dark-border2 bg-dark-bg3/60 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.09em] text-dark-text2">
                      {team}
                    </span>
                    <span className="text-[10px] text-dark-text3">
                      {members.length} {members.length === 1 ? "person" : "people"}
                    </span>
                    {team !== "Administrators" && (() => {
                      const teamIds = members.filter(m => !m.admin).map(m => m.u.user_id);
                      const btn = "rounded border border-dark-border2 bg-dark-bg3/60 px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-dark-text2 transition-colors";
                      return (
                        <span className="ml-auto flex items-center gap-1.5">
                          <button
                            disabled={!canEdit || saving}
                            onClick={() => bulk(teamIds, openPage.key, "none")}
                            title={`Remove ${team}'s access to ${openPage.label}`}
                            className={`${btn} hover:border-red-500/40 hover:text-red-400`}
                          >
                            None
                          </button>
                          <button
                            disabled={!canEdit || saving}
                            onClick={() => bulk(teamIds, openPage.key, "view")}
                            title={`Give all of ${team} View access to ${openPage.label}`}
                            className={`${btn} hover:border-emerald-500/40 hover:text-emerald-400`}
                          >
                            View
                          </button>
                          <button
                            disabled={!canEdit || saving}
                            onClick={() => bulk(teamIds, openPage.key, "edit")}
                            title={`Give all of ${team} Edit access to ${openPage.label}`}
                            className={`${btn} hover:border-indigo-500/40 hover:text-indigo-400`}
                          >
                            Edit
                          </button>
                        </span>
                      );
                    })()}
                  </div>
                  <div className="divide-y divide-dark-border/40">
                    {members.map(({ u, admin, level }) => (
                      <div key={u.user_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-dark-bg3/25">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-[11px] font-bold ${
                            admin ? "border-violet-500/25 bg-violet-500/10 text-violet-400"
                                  : "border-dark-border bg-dark-bg3/50 text-dark-text2"
                          }`}>
                            {u.name?.[0]?.toUpperCase() || "?"}
                          </span>
                          <span className="min-w-0 truncate text-[12px] font-semibold text-dark-text" title={u.email}>
                            {u.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          {!admin && (
                            <div className="relative">
                              <button
                                type="button"
                                aria-haspopup="dialog"
                                aria-expanded={canTeam && teamPicker?.userId === u.user_id}
                                disabled={!canTeam || saving}
                                onClick={e => {
                                  if (!canTeamNow()) return;
                                  setTeamPicker(teamPicker?.userId === u.user_id ? null : { userId: u.user_id, el: e.currentTarget });
                                }}
                                className={`inline-flex h-[30px] w-[150px] items-center justify-between gap-1.5 rounded-full border px-3 text-[11px] font-semibold transition-colors ${
                                  u.user_id in pendingDept
                                    ? "border-amber-500/45 bg-amber-500/12 text-amber-400"
                                    : teamOf(u.user_id) == null
                                      ? "border-dark-border bg-dark-bg3/50 text-dark-text3 hover:border-dark-border2"
                                      : "border-violet-500/30 bg-violet-500/10 text-violet-400 hover:border-violet-500/50"
                                }`}
                              >
                                <span className="truncate">{teamNameOf(u.user_id)}</span>
                                <ChevronDown size={11} className="shrink-0 opacity-70" />
                              </button>
                              <TeamPicker
                                anchor={canTeam && teamPicker?.userId === u.user_id ? teamPicker.el : null}
                                teams={departments}
                                current={teamOf(u.user_id)}
                                onPick={id => setTeam(u.user_id, id)}
                                onClose={() => setTeamPicker(null)}
                              />
                            </div>
                          )}
                          <AccessChoice
                            level={level}
                            locked={admin}
                            canEdit={canEdit && !saving}
                            personName={u.name}
                            pageName={openPage.label}
                            onChange={next => setLevel(u.user_id, openPage.key, next)}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Footer — save from here so a change made in the popup does not
                need the page bar to be found afterwards. */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-dark-border px-5 py-3">
              <span className="text-[11px] font-semibold text-amber-400">
                {dirty ? "Not saved yet" : "\u00a0"}
              </span>
              <span className="flex items-center gap-2">
                <button
                  onClick={() => setOpenKey(null)}
                  className="rounded-lg border border-dark-border2 bg-dark-bg3/60 px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text2 transition-colors hover:text-dark-text"
                >
                  Close
                </button>
                <button
                  onClick={save}
                  disabled={!canEdit || saving || !dirty}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/15 px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400 transition-colors hover:bg-indigo-500/25 disabled:opacity-40"
                 aria-busy={saving}>
                  {<Check size={12} />}
                  {saving ? "Saving…" : "Save"}
                </button>
              </span>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Unsaved-changes bar. Sticks to the bottom so it is reachable from
          anywhere, and says plainly that nothing is live until saved. */}
      {dirty && (
        <div className="sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-500/30 bg-dark-bg2 px-3.5 py-2.5 shadow-lg">
          <span className="inline-flex items-center gap-2 text-[11px] font-semibold text-amber-400">
            <AlertTriangle size={13} /> Not saved yet — these changes are not live until you save.
          </span>
          <span className="flex items-center gap-2">
            <button onClick={() => { setRules(JSON.parse(baseline) as VisibilityUserRules[]); setPendingDept({}); }} disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-dark-border2 bg-dark-bg3/60 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text2 transition-colors hover:text-dark-text disabled:opacity-50">
              <Undo2 size={12} /> Discard
            </button>
            <button onClick={save} disabled={!canEdit || saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/15 px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400 transition-colors hover:bg-indigo-500/25 disabled:opacity-50" aria-busy={saving}>
              {<Check size={12} />}
              {saving ? "Saving…" : "Save changes"}
            </button>
          </span>
        </div>
      )}

    </div>
  )}</PageLoadingBoundary>;
}
