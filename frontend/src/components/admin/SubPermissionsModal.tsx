import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Eye, Edit3, Check, Sliders, Search, CheckCheck, Ban, RotateCcw, PanelsTopLeft, PanelTop, MousePointer2, LayoutDashboard, CornerDownRight } from "lucide-react";
import type { SectionAccess } from "../../types";
import type { DashboardFeature } from "../../lib/dashboardMenu";

export type SectionAccessRules = SectionAccess[string];
export type AccessField = keyof SectionAccessRules;

/** Feature visibility follows the dashboard's existing route entry sections,
 * without turning those alternatives into a stored canonical section grant. */
export function hasFeatureViewAccess(
  section: string,
  sections: Record<string, { can_view?: boolean } | undefined>,
  viewSections: Record<string, string[]> = {},
): boolean {
  return (viewSections[section] || [section]).some(source => sections[source]?.can_view === true);
}

export function normalizeFeaturePermissions(
  access: SectionAccessRules,
  features: readonly DashboardFeature[],
  viewAllowed = access.can_view,
): SectionAccessRules {
  const next = { ...access };
  const registered = new Map<string, DashboardFeature>(features.map(feature => [feature.key, feature]));
  for (const key of Object.keys(next)) {
    if (key.startsWith("can_feature_") && !registered.has(key)) delete (next as Record<string, unknown>)[key];
  }
  const resolved = new Map<string, boolean>();
  const visiting = new Set<string>();
  const allowed = (key: string): boolean => {
    if (resolved.has(key)) return resolved.get(key)!;
    const feature = registered.get(key);
    if (!feature || visiting.has(key) || !viewAllowed ||
        feature.access === "edit" && (!next.can_view || !next.can_edit) || !next[key as AccessField]) return false;
    visiting.add(key);
    const enabled = !feature.parent_key || allowed(feature.parent_key);
    visiting.delete(key);
    resolved.set(key, enabled);
    return enabled;
  };
  for (const feature of features) next[feature.key as AccessField] = allowed(feature.key);
  return next;
}

export function setFeaturePermissions(
  access: SectionAccessRules,
  features: readonly DashboardFeature[],
  keys: readonly string[],
  enabled: boolean,
  viewAllowed = access.can_view,
): SectionAccessRules {
  const next = { ...access };
  const registered = new Map<string, DashboardFeature>(features.map(feature => [feature.key, feature]));
  const visited = new Set<string>();
  const grant = (key: string) => {
    const feature = registered.get(key);
    if (!feature || visited.has(key)) return;
    visited.add(key);
    if (!viewAllowed) next.can_view = true;
    if (feature.access === "edit") { next.can_view = true; next.can_edit = true; }
    if (feature.parent_key) grant(feature.parent_key);
    next[key as AccessField] = true;
  };
  for (const key of keys) {
    if (!registered.has(key)) continue;
    if (enabled) grant(key);
    else next[key as AccessField] = false;
  }
  return normalizeFeaturePermissions(next, features, viewAllowed || next.can_view);
}

// Legacy field names are retained while read-only capabilities stay under View.
export const SECTION_SUB_VIEW_CONFIG: Record<string, { key: AccessField; label: string }[]> = {
  w_list: [{ key: "can_sub_edit_details", label: "View Customer Details (Popup)" }],
  products: [
    { key: "can_sub_edit_details", label: "View Product Details (Drawer)" },
    { key: "can_sub_edit_graphs", label: "View Graph Popups (Views/Sold/Returns)" },
    { key: "can_sub_edit_inventory", label: "View Inventory Popups (Issues)" },
  ],
  returns: [{ key: "can_sub_edit_details", label: "View Return Details (Popup)" }],
  designer: [{ key: "can_sub_edit_details", label: "View Option 1 Details (Popup)" }],
};

export const isViewLevelSubPermission = (section: string, field: AccessField) =>
  (SECTION_SUB_VIEW_CONFIG[section] || []).some(permission => permission.key === field);

/* ── Sub-edit permission catalogue ──────────────────────────────
 * The drawer used to hard-code one JSX block per dashboard. The same
 * information lives here as data so the row pill, the enabled/total badge and
 * the modal body all read from a single source, and `toggleAccess` can cascade
 * a parent `can_edit` down to exactly these children.
 */
export const SECTION_SUB_EDIT_CONFIG: Record<string, { key: AccessField; label: string }[]> = {
  products: [
    { key: "can_sub_edit_prices", label: "Edit Prices & Google Labels" },
    { key: "can_sub_edit_push", label: "Push to Shopify (Bulk/Queue)" },
    { key: "can_sub_edit_notes", label: "Edit Product Notes" },
  ],
  w_list: [
    { key: "can_sub_edit_notes", label: "Edit Comm Preferences" },
  ],
  email: [
    { key: "can_sub_edit_push", label: "Upload / Delete Plan Screenshots" },
  ],
  product_errors: [
    { key: "can_sub_edit_prices", label: "Edit Product Error Sheet" },
    { key: "can_sub_edit_details", label: "Edit Manager Notes" },
    { key: "can_sub_edit_notes", label: "Edit Employee Notes" },
    { key: "can_sub_edit_inventory", label: "Edit Confirmed & Recount Checkboxes" },
  ],
};

/* The Bulk Push tab exposes a view/edit pair per column. Only Products renders
 * this tree — `email` reuses `can_sub_edit_push` for an unrelated upload flag. */
export const PUSH_SUB_PERMS: { label: string; viewKey: AccessField; editKey: AccessField }[] = [
  { label: "All Tags", viewKey: "can_sub_edit_push_view_tags", editKey: "can_sub_edit_push_edit_tags" },
  { label: "Google Label", viewKey: "can_sub_edit_push_view_google_label", editKey: "can_sub_edit_push_edit_google_label" },
  { label: "Status", viewKey: "can_sub_edit_push_view_status", editKey: "can_sub_edit_push_edit_status" },
  { label: "Price", viewKey: "can_sub_edit_push_view_price", editKey: "can_sub_edit_push_edit_price" },
  { label: "Publish Channels", viewKey: "can_sub_edit_push_view_publish_channels", editKey: "can_sub_edit_push_edit_publish_channels" },
  { label: "Notes", viewKey: "can_sub_edit_push_view_notes", editKey: "can_sub_edit_push_edit_notes" },
];

export const sectionHasPushTree = (section: string) => section === "products";

/** Every sub-permission key a section can hold, in the order the modal shows them. */
export function subPermKeysForSection(
  section: string,
  tabs: { key: string; label: string }[] | undefined,
  features: readonly DashboardFeature[] = [],
): AccessField[] {
  const keys: AccessField[] = (tabs || []).map(t => t.key as AccessField);
  (SECTION_SUB_VIEW_CONFIG[section] || []).forEach(s => keys.push(s.key));
  (SECTION_SUB_EDIT_CONFIG[section] || []).forEach(s => keys.push(s.key));
  if (sectionHasPushTree(section)) {
    PUSH_SUB_PERMS.forEach(p => { keys.push(p.viewKey); keys.push(p.editKey); });
  }
  return [...new Set([...keys, ...features.map(feature => feature.key as AccessField)])];
}

/** True when a dashboard row should show the "Configure" pill at all. */
export function sectionHasSubOptions(
  section: string,
  tabs: { key: string; label: string }[] | undefined,
  features: readonly DashboardFeature[] = [],
): boolean {
  return Boolean(features.length || (tabs && tabs.length) || SECTION_SUB_VIEW_CONFIG[section]?.length || SECTION_SUB_EDIT_CONFIG[section]?.length);
}

export function countEnabledSubPerms(
  access: SectionAccessRules,
  section: string,
  tabs: { key: string; label: string }[] | undefined,
  features: readonly DashboardFeature[] = [],
): { enabled: number; total: number } {
  const keys = subPermKeysForSection(section, tabs, features);
  return { enabled: keys.filter(k => Boolean(access[k])).length, total: keys.length };
}

/* ── Resizable popup ───────────────────────────────────────────
 * Same behaviour, handle set and reset gesture as the Designer / Task Tracker
 * / Dropship Checker dialogs: drag any of the eight edges or corners,
 * double-click the header to snap back to the default size. Mechanics mirror
 * `useResizablePopup` in DropshipCheckerPage.tsx, which notes that copying
 * this hook is preferred over sharing it.
 */
const POPUP_MIN_W = 460;
const POPUP_MIN_H = 360;

type PopupSize = { w: number; h: number };

const defaultPopupSize = () => ({
  w: Math.round(Math.min(880, window.innerWidth * 0.9)),
  h: Math.round(window.innerHeight * 0.84),
});

type PopupDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const POPUP_HANDLES: { dir: PopupDir; className: string }[] = [
  { dir: "n", className: "left-5 right-5 top-0 h-2.5 cursor-ns-resize settings-resize-edge" },
  { dir: "s", className: "bottom-0 left-5 right-5 h-2.5 cursor-ns-resize settings-resize-edge" },
  { dir: "w", className: "bottom-5 left-0 top-5 w-2.5 cursor-ew-resize settings-resize-edge" },
  { dir: "e", className: "bottom-5 right-0 top-5 w-2.5 cursor-ew-resize settings-resize-edge" },
  { dir: "nw", className: "left-0 top-0 h-5 w-5 cursor-nwse-resize" },
  { dir: "ne", className: "right-0 top-0 h-5 w-5 cursor-nesw-resize" },
  { dir: "sw", className: "bottom-0 left-0 h-5 w-5 cursor-nesw-resize" },
  { dir: "se", className: "bottom-0 right-0 h-5 w-5 cursor-nwse-resize" },
];

function useResizablePopup(defaultSize?: PopupSize) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState(() => defaultSize ?? defaultPopupSize());

  const start = (event: React.MouseEvent, dir: PopupDir) => {
    event.preventDefault();
    event.stopPropagation();
    const box = ref.current;
    if (!box) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const { w: startW, h: startH } = size;
    /* A centred box grows from both sides at once, so a west or north drag
       counts double to keep the pointer on the edge it grabbed. */
    const dx = dir.includes("w") ? -2 : dir.includes("e") ? 2 : 0;
    const dy = dir.includes("n") ? -2 : dir.includes("s") ? 2 : 0;

    let next = { w: startW, h: startH };
    let frame = 0;
    /* Write straight to the node during the drag and commit to state on
       release — one paint per frame instead of a full re-render per move. */
    const paint = () => {
      frame = 0;
      box.style.width = `${next.w}px`;
      box.style.height = `${next.h}px`;
    };
    const onMove = (moveEvent: MouseEvent) => {
      next = {
        w: Math.max(POPUP_MIN_W, Math.min(window.innerWidth - 24, startW + (moveEvent.clientX - startX) * dx)),
        h: Math.max(POPUP_MIN_H, Math.min(window.innerHeight - 24, startH + (moveEvent.clientY - startY) * dy)),
      };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onUp = () => {
      if (frame) cancelAnimationFrame(frame);
      setSize(next);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };

    document.body.style.userSelect = "none";
    document.body.style.cursor = getComputedStyle(event.currentTarget as Element).cursor;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const reset = () => setSize(defaultSize ?? defaultPopupSize());

  return { ref, size, start, reset };
}

// ── Primitives ────────────────────────────────────────────────
// Tints stay in the /10–/30 range over `-400` text utilities, which index.css
// remaps to a dark ink under `.light` — one class string, correct contrast in
// both themes.

import { ToggleSwitch } from "../ui/ToggleSwitch";
export { ToggleSwitch };

type PermissionAppearance = "default" | "settings";

function CheckPill({ checked, label, onChange, disabled, tone = "indigo", appearance = "default" }: {
  checked: boolean;
  label: string;
  onChange: () => void;
  disabled?: boolean;
  tone?: "indigo" | "emerald";
  appearance?: PermissionAppearance;
}) {
  const onTone = tone === "emerald"
    ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
    : "border-indigo-500/25 bg-indigo-500/10 text-indigo-400";
  return (
    <button
      type="button"
      aria-pressed={checked}
      disabled={disabled}
      onClick={onChange}
      className={appearance === "settings" ? "settings-check-pill flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40" : `flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-[12px] font-medium transition-all ${
        checked ? onTone : "border-dark-border bg-dark-bg3/30 text-dark-text2 hover:border-dark-border2 hover:bg-dark-bg3/60"
      } ${disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"}`}
    >
      <span
        className={appearance === "settings" ? "settings-check-mark flex h-4 w-4 shrink-0 items-center justify-center rounded border" : `flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded border transition-colors ${
          checked ? (tone === "emerald" ? "border-emerald-400 bg-emerald-500" : "border-indigo-400 bg-indigo-500") : "border-dark-border2 bg-dark-bg"
        }`}
      >
        {checked && <Check size={10} className="text-white" strokeWidth={3.5} />}
      </span>
      <span className="min-w-0 flex-1 leading-snug">{label}</span>
    </button>
  );
}

type PermItem = { id: string; label: string; where?: string; checked: boolean; blocked: boolean; toggle: () => void };

/* One permission as a plain row with a switch, the same control Page Access uses.
   No tinted backgrounds or ticks: the switch alone shows what is on. */
function PermRow({ checked, label, onChange, disabled, tone, compact }: {
  checked: boolean; label: string; onChange: () => void; disabled?: boolean; tone: "indigo" | "emerald";
  compact?: boolean;
}) {
  return (
    <div className={`flex min-w-0 items-center justify-between border border-dark-border transition-colors hover:bg-dark-bg3/40 ${compact ? "gap-2 rounded-md px-2 py-1" : "gap-3 rounded-lg px-3 py-2"} ${disabled ? "opacity-45" : ""}`}>
      <span className={`min-w-0 flex-1 text-[12px] leading-snug ${checked ? "font-medium text-dark-text" : "text-dark-text2"}`}>{label}</span>
      <ToggleSwitch label={label} tone={tone} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

/* Settings uses the same pastel permission labels as Page Access; the default
 * palette remains unchanged for other dashboards. */
const GROUP_TONES = {
  indigo: "border-indigo-500/25 bg-indigo-500/10 text-indigo-400",
  emerald: "border-emerald-500/25 bg-emerald-500/10 text-emerald-400",
  slate: "border-dark-border2 bg-dark-bg3/60 text-dark-text2",
} as const;

/* A group heading that carries its own All / None pair. Every block of
 * options is bulk-settable on its own, so an admin grants the whole group in
 * one click and then unticks only the rows they want to withhold. */
function GroupHeader({ icon: Icon, label, tone, enabled, total, onAll, onNone, disabled, appearance = "default" }: {
  icon: React.ElementType;
  label: string;
  tone: keyof typeof GROUP_TONES;
  enabled: number;
  total: number;
  onAll: () => void;
  onNone: () => void;
  disabled?: boolean;
  appearance?: PermissionAppearance;
}) {
  const btn = "rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-40";
  const settingsTone = tone === "indigo" ? "violet" : tone === "emerald" ? "emerald" : "blue";
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {/* Same shape, scale, inset highlight and trailing counter as
          `HeaderPill` in SettingsPage, so the drawer and this dialog read as
          one system rather than two. */}
      <span data-tone={appearance === "settings" ? settingsTone : undefined} className={appearance === "settings" ? "settings-heading inline-flex items-center gap-2 text-xs" : `inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.09em] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ${GROUP_TONES[tone]}`}>
        <Icon size={10} className="shrink-0" />
        <span className="truncate">{label}</span>
        <span className="ml-0.5 rounded border border-current/25 px-1.5 py-px text-[9px] font-bold tabular-nums opacity-85">
          {enabled}/{total}
        </span>
      </span>
      <span className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={disabled || enabled === total}
          onClick={onAll}
          data-tone={appearance === "settings" ? settingsTone : undefined}
          className={appearance === "settings" ? "settings-secondary px-3 text-xs" : `${btn} border-dark-border2 bg-dark-bg3/60 text-dark-text2 hover:border-emerald-500/40 hover:text-emerald-400`}
        >
          Select All
        </button>
        <button
          type="button"
          disabled={disabled || enabled === 0}
          onClick={onNone}
          data-tone={appearance === "settings" ? "rose" : undefined}
          className={appearance === "settings" ? "settings-secondary px-3 text-xs" : `${btn} border-dark-border2 bg-dark-bg3/60 text-dark-text2 hover:border-red-500/40 hover:text-red-400`}
        >
          Clear
        </button>
      </span>
    </div>
  );
}

// ── Modal ─────────────────────────────────────────────────────
interface SubPermissionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  sectionKey: string;
  sectionLabel: string;
  sectionIcon: React.ElementType;
  userName: string;
  access: SectionAccessRules;
  tabs: { key: string; label: string }[] | undefined;
  features?: readonly DashboardFeature[];
  featureViewAllowed?: boolean;
  disabled?: boolean;
  appearance?: PermissionAppearance;
  defaultSize?: PopupSize;
  /** Delegates to the drawer's `toggleAccess` so all cascade rules stay in one place. */
  onToggle: (field: AccessField) => void;
  /** Enables or disables every sub-permission of this section at once. */
  onBulkSet: (enabled: boolean) => void;
  /** Enables or disables an arbitrary subset — one group, or one push column. */
  onBulkSetKeys: (keys: AccessField[], enabled: boolean) => void;
  /** Settings only: access rules of sections that back linked tabs. */
  linkedAccess?: Record<string, SectionAccessRules | undefined>;
  onToggleLinked?: (section: string, field: "can_view" | "can_edit") => void;
}

/* ── Settings Configure tree ───────────────────────────────────
 * Presents one dashboard as: Main page → its tabs → what lives inside each
 * tab (popups, sheets, actions). Only placements that are certain are listed
 * in LEGACY_PARENT; anything unplaced sits under Main page. The stored keys
 * and cascade rules are unchanged — this is a presentation of the same data.
 */
const LEGACY_PARENT: Record<string, Partial<Record<string, string>>> = {
  email: {
    can_sub_edit_push: "can_sub_view_email_klaviyo",
    can_feature_email_account_refresh: "can_sub_view_email_klaviyo",
    can_feature_email_plan_gallery: "can_sub_view_email_klaviyo",
    can_feature_email_plan_image: "can_sub_view_email_klaviyo",
  },
  ads: {
    can_feature_ads_conversions_summary: "can_sub_view_ads_conversions",
    can_feature_ads_conversions_table: "can_sub_view_ads_conversions",
    can_feature_ads_conversions_refresh: "can_sub_view_ads_conversions",
    can_feature_ads_order_tracking_refresh: "can_sub_view_ads_order_tracking",
  },
  returns: {
    can_sub_edit_details: "can_feature_returns_returns",
    can_feature_returns_manual_edit: "can_sub_view_returns_manual_returns",
    can_feature_returns_manual_image: "can_sub_view_returns_manual_returns",
    can_feature_returns_manual_columns: "can_sub_view_returns_manual_returns",
    can_feature_returns_manual_refresh: "can_sub_view_returns_manual_returns",
    can_feature_returns_redo_image: "can_sub_view_returns_returns_redo",
    can_feature_returns_redo_columns: "can_sub_view_returns_returns_redo",
    can_feature_returns_redo_export: "can_sub_view_returns_returns_redo",
  },
  designer: {
    can_sub_edit_details: "can_sub_view_designer_option1",
    can_feature_des_option2: "can_sub_view_designer_option1",
    can_feature_des_images_sheet: "can_sub_view_designer_images",
    can_feature_des_images_drive: "can_sub_view_designer_images",
    can_feature_des_images_root: "can_sub_view_designer_images",
    can_feature_des_image_editor: "can_sub_view_designer_images",
    can_feature_des_image_upload: "can_sub_view_designer_images",
    can_feature_des_drive_upload: "can_sub_view_designer_images",
    can_feature_des_image_refresh: "can_sub_view_designer_images",
    can_feature_des_drive_delete: "can_sub_view_designer_images",
    can_feature_des_drive_folders: "can_sub_view_designer_images",
    can_feature_des_drive_connections: "can_sub_view_designer_images",
    can_feature_des_google_account: "can_sub_view_designer_images",
    can_feature_des_image_download: "can_sub_view_designer_images",
    can_feature_des_image_pipeline: "can_sub_view_designer_images",
    can_feature_des_image_assign: "can_sub_view_designer_images",
    can_feature_des_o1_overview: "can_sub_edit_details",
    can_feature_des_o1_info: "can_sub_edit_details",
    can_feature_des_o1_planning: "can_sub_edit_details",
    can_feature_des_o1_result: "can_sub_edit_details",
    can_feature_des_o1_info_template: "can_sub_edit_details",
    can_feature_des_o1_custom_tools: "can_sub_view_designer_option1",
    can_feature_des_o1_edit_form: "can_sub_view_designer_option1",
    can_feature_des_o1_arrange: "can_sub_view_designer_option1",
    can_feature_des_o1_media_picker: "can_sub_view_designer_option1",
    can_feature_des_o1_asset_menu: "can_sub_view_designer_option1",
    can_feature_des_o1_prompt_instructions: "can_sub_view_designer_option1",
  },
  products: {
    can_sub_edit_inventory: "can_sub_view_products_issues",
    can_sub_edit_details: "can_feature_products_all",
    can_sub_edit_graphs: "can_feature_products_all",
    can_sub_edit_prices: "can_feature_products_all",
    can_sub_edit_push: "can_feature_products_all",
    can_sub_edit_notes: "can_feature_products_all",
  },
  product_errors: {
    can_feature_pe_listing_health: "can_sub_view_product_errors_listing",
    can_feature_pe_listing_overview: "can_sub_view_product_errors_listing",
    can_feature_pe_listing_connections: "can_sub_view_product_errors_listing",
    can_feature_pe_oos_overview: "can_sub_view_product_errors_oos",
    can_feature_pe_oos_details: "can_sub_view_product_errors_oos",
    can_feature_pe_oos_connections: "can_sub_view_product_errors_oos",
    can_feature_pe_oos_image: "can_sub_view_product_errors_oos",
    can_feature_pe_oos_refresh: "can_sub_view_product_errors_oos",
    can_sub_edit_prices: "can_sub_view_product_errors_product_error",
    can_sub_edit_details: "can_sub_view_product_errors_product_error",
    can_sub_edit_notes: "can_sub_view_product_errors_product_error",
  },
};

/* Tabs of one dashboard that run on another section's own permission
   (e.g. Customer Service → Missed Calls). `children` are this dashboard's
   feature keys that live inside that tab; their own children follow parent_key. */
export const LINKED_TABS: Record<string, { section: string; label: string; children: string[] }[]> = {
  sop: [
    { section: "tdo_sop", label: "Employee Productivity", children: ["can_feature_sop_create_task", "can_feature_sop_edit_rows", "can_feature_sop_detail_edit"] },
  ],
  customer_service: [
    { section: "missed_calls", label: "Missed Calls", children: [] },
    { section: "chargeback_risk", label: "Chargeback Risk", children: ["can_feature_cs_chargeback_case"] },
  ],
};

export default function SubPermissionsModal({
  isOpen, onClose, sectionKey, sectionLabel, sectionIcon: Icon,
  userName, access, tabs, features = [], disabled = false, appearance = "default", onToggle, onBulkSet, onBulkSetKeys,
  featureViewAllowed = access.can_view, defaultSize,
  linkedAccess, onToggleLinked,
}: SubPermissionsModalProps) {
  const { ref, size, start, reset } = useResizablePopup(defaultSize);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"all" | "on" | "off">("all");
  // Settings keeps its light, sidebar-aware backdrop; the dialog itself uses the original look.
  const settingsBackdrop = appearance === "settings";
  const toolbarControlSize = settingsBackdrop ? "settings-permissions-control" : "py-1.5";
  const settingsAppearance = false;

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const subEdits = SECTION_SUB_EDIT_CONFIG[sectionKey] || [];
  const viewTabs = [...(tabs || []), ...(SECTION_SUB_VIEW_CONFIG[sectionKey] || [])];
  const showPushTree = sectionHasPushTree(sectionKey) && Boolean(access.can_sub_edit_push);
  const { enabled, total } = countEnabledSubPerms(access, sectionKey, tabs, features);

  const count = (keys: AccessField[]) => keys.filter(k => Boolean(access[k])).length;
  const tabKeys = viewTabs.map(t => t.key as AccessField);
  const subEditKeys = subEdits.map(s => s.key);
  const pushViewKeys = PUSH_SUB_PERMS.map(p => p.viewKey);
  const pushEditKeys = PUSH_SUB_PERMS.map(p => p.editKey);
  const pushAllKeys = [...pushViewKeys, ...pushEditKeys];

  /* Flatten everything into two lists of pills. `where` names the tab a popup
     or action lives in, so an owner can tell "Case details" is inside Chargeback. */
  const simple = (() => {
    type Item = PermItem;
    const view: Item[] = [];
    const edit: Item[] = [];
    const byKey = new Map(features.map(f => [f.key as string, f]));
    const linked = LINKED_TABS[sectionKey] || [];
    const tabLabel = new Map<string, string>([...(tabs || []).map(t => [t.key, t.label] as const), ...features.filter(f => f.kind === "tab").map(f => [f.key as string, f.label] as const)]);
    const placed = LEGACY_PARENT[sectionKey] || {};
    const whereOf = (key: string): string | undefined => {
      let current: string | undefined = key;
      const seen = new Set<string>();
      while (current && !seen.has(current)) {
        seen.add(current);
        const home = linked.find(tab => tab.children.includes(current!));
        if (home) return home.label;
        if (current !== key && tabLabel.has(current)) return tabLabel.get(current);
        current = (byKey.get(current)?.parent_key ?? placed[current]) || undefined;
      }
      return undefined;
    };
    // Items inside a linked tab stay locked while that tab itself is off.
    const linkedOff = (key: string) => {
      let current: string | undefined = key;
      while (current) {
        const home = linked.find(tab => tab.children.includes(current!));
        if (home) return !linkedAccess?.[home.section]?.can_view;
        current = byKey.get(current)?.parent_key ?? undefined;
      }
      return false;
    };
    const own = (key: string, label: string): Item => ({
      id: key, label, where: whereOf(key), checked: Boolean(access[key as AccessField]), blocked: linkedOff(key),
      toggle: () => onToggle(key as AccessField),
    });
    (tabs || []).forEach(tab => view.push(own(tab.key, tab.label)));
    linked.forEach(tab => {
      const rules = linkedAccess?.[tab.section];
      view.push({ id: `${tab.section}:view`, label: tab.label, checked: Boolean(rules?.can_view), blocked: !onToggleLinked, toggle: () => onToggleLinked?.(tab.section, "can_view") });
      edit.push({ id: `${tab.section}:edit`, label: `Edit ${tab.label}`, checked: Boolean(rules?.can_edit), blocked: !onToggleLinked || !rules?.can_view, toggle: () => onToggleLinked?.(tab.section, "can_edit") });
    });
    features.filter(f => f.kind === "tab").forEach(f => view.push(own(f.key, f.label)));
    (SECTION_SUB_VIEW_CONFIG[sectionKey] || []).forEach(item => view.push(own(item.key as string, item.label)));
    features.filter(f => f.kind !== "tab" && f.access === "view").forEach(f => view.push(own(f.key, f.label)));
    (SECTION_SUB_EDIT_CONFIG[sectionKey] || []).forEach(item => edit.push({ ...own(item.key as string, item.label), blocked: !access.can_edit }));
    features.filter(f => f.access === "edit").forEach(f => { const item = own(f.key, f.label); edit.push({ ...item, blocked: item.blocked || !access.can_edit }); });
    return { view, edit };
  })();

  const q = query.trim().toLowerCase();
  const visible = (item: PermItem) =>
    (!q || item.label.toLowerCase().includes(q) || (item.where || "").toLowerCase().includes(q)) &&
    (status === "all" || item.checked === (status === "on"));

  return createPortal(
    <div
      style={{ left: "var(--tdo-sidebar-w, 60px)", ...(settingsBackdrop ? { backgroundColor: "rgb(0 0 0 / .22)", backdropFilter: "none" } : {}) }}
      className={`${settingsBackdrop ? "settings-surface " : "bg-black/50 "}fixed bottom-0 right-0 top-0 z-[110] flex items-center justify-center p-3 sm:p-5`}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={`${sectionLabel} sub-permissions for ${userName}`}
        onClick={e => e.stopPropagation()}
        style={{ width: size.w, height: size.h, maxWidth: "100%", maxHeight: "100%" }}
        className={`relative flex min-w-0 flex-col overflow-hidden border border-dark-border2 bg-dark-bg2 shadow-2xl ${settingsBackdrop ? "rounded-md" : "rounded-xl"}`}
      >
        {/* Drag any edge or corner to resize; double-click the header or use ↺ to reset. */}
        {POPUP_HANDLES.map(h => (
          <div key={h.dir} onMouseDown={e => start(e, h.dir)} className={`absolute z-20 ${h.className}`} />
        ))}
        {settingsBackdrop && <span className="settings-resize-grip" aria-hidden="true" />}

        {/* Header */}
        <div
          onDoubleClick={reset}
          title="Double-click to reset size"
          className={`shrink-0 cursor-default select-none border-b border-dark-border bg-dark-bg3/30 ${settingsBackdrop ? "px-3 py-2.5 sm:px-4" : "px-4 py-3.5 sm:px-5"}`}
        >
          <div className="flex items-start gap-3">
            <div data-tone={settingsAppearance ? "blue" : undefined} className={settingsAppearance ? "settings-chip flex h-8 w-8 shrink-0 items-center justify-center rounded-md" : "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-indigo-500/25 bg-indigo-500/10 text-indigo-400"}>
              <Icon size={16} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 data-tone={settingsAppearance ? "blue" : undefined} className={settingsAppearance ? "settings-heading text-sm" : "truncate text-[13px] font-bold text-dark-text"}>{sectionLabel}</h3>
                <span data-tone={enabled === total && total > 0 ? "accent" : "neutral"} className={settingsAppearance ? "settings-chip shrink-0 tabular-nums" : `inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.09em] ${
                  enabled === total && total > 0
                    ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
                    : "border-dark-border2 bg-dark-bg3/60 text-dark-text3"
                }`}>
                  {enabled}/{total} active
                </span>
              </div>
              <p className={settingsAppearance ? "mt-1 truncate text-xs text-dark-text2" : "mt-0.5 truncate text-[11px] text-dark-text3"}>{settingsAppearance ? userName : `Sub-permissions for ${userName}`}</p>
            </div>
            <button
              type="button"
              onClick={reset}
              aria-label="Reset dialog size"
              title="Reset size"
              className="shrink-0 rounded-lg p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"
            >
              <RotateCcw size={14} />
            </button>
            <button
              onClick={onClose}
              aria-label="Close"
              className={settingsAppearance ? "settings-secondary flex shrink-0 items-center justify-center" : "shrink-0 rounded-lg p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className={`scrollbar-thin min-h-0 flex-1 overflow-y-auto ${settingsBackdrop ? "settings-permissions-body px-3 py-2.5 sm:px-4" : "px-4 py-4 sm:px-5"}`}>
          <fieldset disabled={disabled} className={`min-w-0 ${settingsBackdrop ? "space-y-2.5" : "space-y-4"}`}>
          <legend className="sr-only">{sectionLabel} permissions</legend>

          {/* Toolbar: the two master switches, bulk actions, then search and an on/off filter. */}
          <div className={`border border-dark-border bg-dark-bg3/25 ${settingsBackdrop ? "flex flex-wrap items-center gap-2 rounded-md p-2" : "space-y-2.5 rounded-xl p-3"}`}>
            <div className={settingsBackdrop ? "contents" : "flex flex-wrap items-center gap-x-5 gap-y-2"}>
              <label className="flex items-center gap-2.5">
                <Eye size={14} className="shrink-0 text-emerald-500" />
                <span className="text-[12px] font-semibold text-dark-text">View access</span>
                <ToggleSwitch label="View access" tone="emerald" checked={Boolean(access.can_view)} onChange={() => onToggle("can_view")} />
              </label>
              <label className="flex items-center gap-2.5">
                <Edit3 size={14} className="shrink-0 text-indigo-400" />
                <span className="text-[12px] font-semibold text-dark-text">Edit access</span>
                <ToggleSwitch label="Edit access" tone="indigo" checked={Boolean(access.can_edit)} disabled={!access.can_view} onChange={() => onToggle("can_edit")} />
              </label>
              <span className={`flex items-center gap-1.5 ${settingsBackdrop ? "shrink-0 whitespace-nowrap" : "ml-auto"}`}>
                <button type="button" onClick={() => onBulkSet(true)} className={`inline-flex items-center gap-1.5 rounded-lg border border-dark-border2 bg-dark-bg px-2.5 text-[11px] font-semibold text-dark-text2 transition-colors hover:border-emerald-500/40 hover:text-emerald-500 ${toolbarControlSize}`}>
                  <CheckCheck size={12} /> Select all
                </button>
                <button type="button" onClick={() => onBulkSet(false)} className={`inline-flex items-center gap-1.5 rounded-lg border border-dark-border2 bg-dark-bg px-2.5 text-[11px] font-semibold text-dark-text2 transition-colors hover:border-red-500/40 hover:text-red-500 ${toolbarControlSize}`}>
                  <Ban size={12} /> Clear all
                </button>
              </span>
            </div>
            <div className={`flex flex-wrap items-center gap-2 ${settingsBackdrop ? "ml-auto max-w-full" : ""}`}>
              <div className={`relative ${settingsBackdrop ? "w-56 max-w-full" : "min-w-[180px] flex-1"}`}>
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  aria-label="Filter permissions"
                  placeholder="Filter permissions…"
                  className={`w-full rounded-lg border border-dark-border2 bg-dark-bg pl-8 pr-2.5 text-[12px] text-dark-text placeholder:text-dark-text3 focus:border-indigo-500/50 focus:outline-none ${toolbarControlSize}`}
                />
              </div>
              <div role="group" aria-label="Show" className="flex overflow-hidden rounded-lg border border-dark-border2 bg-dark-bg text-[11px] font-semibold">
                {(["all", "on", "off"] as const).map(option => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={status === option}
                    onClick={() => setStatus(option)}
                    className={`px-3 py-1.5 capitalize transition-colors ${status === option ? "bg-indigo-500/15 text-indigo-400" : "text-dark-text3 hover:text-dark-text"}`}
                  >
                    {option === "all" ? "All" : option === "on" ? "On" : "Off"}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className={settingsBackdrop ? "settings-permissions-sections" : "space-y-4"}>
          {[
            { title: "View permissions", icon: Eye, tone: "emerald" as const, items: simple.view, fallback: "Pages & tabs" },
            { title: "Edit permissions", icon: Edit3, tone: "indigo" as const, items: simple.edit, fallback: "General" },
          ].filter(section => section.items.length > 0).map(section => {
            const shown = section.items.filter(visible);
            const groups = new Map<string, PermItem[]>();
            shown.forEach(item => { const key = item.where || section.fallback; groups.set(key, [...(groups.get(key) || []), item]); });
            const on = section.items.filter(item => item.checked).length;
            const SectionIcon = section.icon;
            const setMany = (list: PermItem[], turnOn: boolean) => list.forEach(item => {
              if (item.checked === turnOn) return;
              if (turnOn && item.blocked) return;
              item.toggle();
            });
            return (
              <section key={section.title} aria-label={section.title} className={`min-w-0 ${settingsBackdrop ? "space-y-1.5" : "space-y-3"}`}>
                <div className={`flex flex-wrap items-center gap-2 border-b border-dark-border ${settingsBackdrop ? "pb-1" : "pb-2"}`}>
                  <SectionIcon size={14} className={section.tone === "emerald" ? "text-emerald-500" : "text-indigo-400"} />
                  <h4 className="text-[12px] font-bold text-dark-text">{section.title}</h4>
                  <span className="rounded-md bg-dark-bg3/70 px-1.5 py-px text-[10px] font-semibold tabular-nums text-dark-text2">{on}/{section.items.length}</span>
                  <span className="ml-auto flex items-center gap-1">
                    <button type="button" disabled={!featureViewAllowed || on === section.items.length} onClick={() => setMany(section.items, true)} className="rounded-md px-2 py-1 text-[11px] font-semibold text-dark-text2 transition-colors hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-40">All</button>
                    <button type="button" disabled={!featureViewAllowed || on === 0} onClick={() => setMany(section.items, false)} className="rounded-md px-2 py-1 text-[11px] font-semibold text-dark-text2 transition-colors hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-40">None</button>
                  </span>
                </div>
                {groups.size === 0 && <p className="py-3 text-center text-[12px] text-dark-text3">Nothing matches the filter.</p>}
                <div className={settingsBackdrop ? "settings-permission-groups" : "space-y-3"}>
                {[...groups].map(([name, list]) => {
                  const groupOn = list.filter(item => item.checked).length;
                  return (
                    <div key={name} className={`${settingsBackdrop ? "settings-permission-group" : ""} ${!featureViewAllowed ? "opacity-45" : ""}`}
                      style={settingsBackdrop ? { "--permission-count": list.length } as React.CSSProperties : undefined}>
                      <div className={`flex items-center gap-2 ${settingsBackdrop ? "mb-0.5" : "mb-1.5"}`}>
                        <CornerDownRight size={11} className="shrink-0 text-dark-text3" />
                        <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-dark-text3">{name}</span>
                        <span className="text-[10px] tabular-nums text-dark-text3">{groupOn}/{list.length}</span>
                        <button type="button" disabled={!featureViewAllowed} onClick={() => setMany(list, groupOn !== list.length)} className="ml-auto rounded px-1.5 py-0.5 text-[10px] font-semibold text-dark-text3 transition-colors hover:text-dark-text disabled:opacity-40">
                          {groupOn === list.length ? "Clear" : "All"}
                        </button>
                      </div>
                      <div className={settingsBackdrop ? "settings-permission-options" : "grid grid-cols-1 gap-1.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6"}>
                        {list.map(item => (
                          <PermRow key={item.id} tone={section.tone} label={item.label} checked={item.checked} disabled={!featureViewAllowed || item.blocked} onChange={item.toggle} compact={settingsBackdrop} />
                        ))}
                      </div>
                    </div>
                  );
                })}
                </div>
              </section>
            );
          })}
          </div>

          {/* Bulk Push column matrix — Products only */}
          {showPushTree && (
            <div className="space-y-2">
              <GroupHeader
                appearance={appearance}
                icon={Sliders}
                label="Bulk Push Column Permissions"
                tone="slate"
                enabled={count(pushAllKeys)}
                total={pushAllKeys.length}
                onAll={() => onBulkSetKeys(pushAllKeys, true)}
                onNone={() => onBulkSetKeys(pushAllKeys, false)}
              />
              <div className={`overflow-hidden border border-dark-border bg-dark-bg3/20 ${settingsAppearance ? "rounded-md" : "rounded-lg"}`}>
                {/* Column-wide All / None for each side, so "give every view but
                    only some edits" takes two clicks and then a few unticks. */}
                <div className="grid grid-cols-[1fr_auto] items-center gap-3 border-b border-dark-border/60 bg-dark-bg3/50 px-3 py-2">
                  <span data-tone={settingsAppearance ? "blue" : undefined} className={settingsAppearance ? "settings-heading text-xs" : "text-[9px] font-bold uppercase tracking-wider text-dark-text3"}>Column</span>
                  <span className="flex items-center gap-3 pr-0.5">
                    <span className="flex w-14 flex-col items-center gap-1">
                      <span data-tone={settingsAppearance ? "emerald" : undefined} className={settingsAppearance ? "settings-chip" : "text-[9px] font-bold uppercase text-emerald-400"}>View</span>
                      <button
                        type="button"
                        onClick={() => onBulkSetKeys(pushViewKeys, count(pushViewKeys) !== pushViewKeys.length)}
                        data-tone={settingsAppearance ? "emerald" : undefined}
                        className={settingsAppearance ? "settings-secondary px-2 text-xs" : "rounded border border-dark-border2 bg-dark-bg3/60 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-dark-text2 transition-colors hover:border-emerald-500/40 hover:text-emerald-400"}
                      >
                        {count(pushViewKeys) === pushViewKeys.length ? "Clear" : "All"}
                      </button>
                    </span>
                    <span className="flex w-14 flex-col items-center gap-1">
                      <span data-tone={settingsAppearance ? "violet" : undefined} className={settingsAppearance ? "settings-chip" : "text-[9px] font-bold uppercase text-indigo-400"}>Edit</span>
                      <button
                        type="button"
                        onClick={() => onBulkSetKeys(pushEditKeys, count(pushEditKeys) !== pushEditKeys.length)}
                        data-tone={settingsAppearance ? "violet" : undefined}
                        className={settingsAppearance ? "settings-secondary px-2 text-xs" : "rounded border border-dark-border2 bg-dark-bg3/60 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-400"}
                      >
                        {count(pushEditKeys) === pushEditKeys.length ? "Clear" : "All"}
                      </button>
                    </span>
                  </span>
                </div>
                <div className="divide-y divide-dark-border/30">
                  {PUSH_SUB_PERMS.map(perm => (
                    <div key={perm.label} className={`grid grid-cols-[1fr_auto] items-center gap-3 px-3 transition-colors hover:bg-dark-bg3/40 ${settingsBackdrop ? "py-1" : "py-2"}`}>
                      <span className="truncate text-[12px] font-medium text-dark-text2">{perm.label}</span>
                      <span className="flex items-center gap-3 pr-0.5">
                        <span className="flex w-14 justify-center">
                          <ToggleSwitch label={`${perm.label} view access`} tone="emerald" checked={Boolean(access[perm.viewKey])} onChange={() => onToggle(perm.viewKey)} />
                        </span>
                        <span className="flex w-14 justify-center">
                          <ToggleSwitch label={`${perm.label} edit access`} tone={settingsAppearance ? "emerald" : "indigo"} checked={Boolean(access[perm.editKey])} disabled={!access[perm.viewKey]} onChange={() => onToggle(perm.editKey)} />
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {!settingsAppearance && features.length === 0 && viewTabs.length === 0 && subEdits.length === 0 && (
            <p className={`${settingsAppearance ? "rounded-md" : "rounded-lg"} border border-dark-border bg-dark-bg3/30 px-3 py-4 text-center text-[12px] text-dark-text3`}>
              This dashboard has no configurable sub-permissions.
            </p>
          )}
          </fieldset>
        </div>

        {/* Footer */}
        <div className={`shrink-0 border-t border-dark-border bg-dark-bg2 ${settingsBackdrop ? "flex flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4" : "px-4 py-3 sm:px-5"}`}>
          <p className={`text-xs text-dark-text2 ${settingsBackdrop ? "" : "mb-2 text-center"}`}>Changes save automatically and apply live for this user.</p>
          <button onClick={onClose} className={`btn-primary justify-center py-2 text-xs ${settingsBackdrop ? "ml-auto px-4" : "w-full"}`}>
            <Check size={12} /> Done
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
