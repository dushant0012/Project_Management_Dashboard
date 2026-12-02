import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useState, useEffect, useCallback } from "react";
import { api } from "../../lib/api";
import { Check, RefreshCw, Save, ChevronDown, ChevronRight, Search, Eye, Edit2 } from "lucide-react";

// ─── Column definitions ────────────────────────────────────────────────────────
const PRODUCT_COLUMNS = [
  { key: "bulk_edit",        label: "Bulk Edit",       editable: true },
  { key: "image",            label: "Image",           editable: false },
  { key: "style",            label: "Style #",         editable: false },
  { key: "approval",         label: "Approval",        editable: true },
  { key: "vendor",           label: "Vendor",          editable: true },
  { key: "retail",           label: "Retail",          editable: true },
  { key: "wholesale",        label: "Wholesale",       editable: true },
  { key: "google_label",     label: "Google Label",    editable: true },
  { key: "volume",           label: "Volume",          editable: false },
  { key: "position",         label: "Position",        editable: false },
  { key: "views",            label: "Views",           editable: false },
  { key: "sold",             label: "Sold",            editable: false },
  { key: "retail_sold",      label: "Retail Sold",     editable: false },
  { key: "return_no",        label: "Return No",       editable: false },
  { key: "returns",          label: "Return",          editable: false },
  { key: "conversion_rate",  label: "Conversion Rate", editable: false },
  { key: "stock",            label: "Stock",           editable: true },
  { key: "total_reviews",    label: "Total Reviews",   editable: false },
  { key: "avg_rating",       label: "Avg Rating",      editable: false },
  { key: "tdo_status",       label: "TDO Status",      editable: true },
  { key: "inventory_issues", label: "Inventory Issues",editable: false },
  { key: "status",           label: "Status",          editable: true },
  { key: "tags",             label: "Tags",            editable: true },
  { key: "notes",            label: "Notes",           editable: true },
  { key: "created_at",       label: "Created At",      editable: false },
] as const;

// ─── Bulk Push Tab definitions ─────────────────────────────────────────────────
const BULK_TABS = [
  { key: "details",         label: "Overview" },
  { key: "tags",            label: "All Tags" },
  { key: "googleLabel",     label: "Google Label" },
  { key: "status",          label: "Status" },
  { key: "price",           label: "Price" },
  { key: "publishChannels", label: "Publish Channels" },
  { key: "work",            label: "Work" },
  { key: "notes",           label: "Notes" },
] as const;

type AccessRule = { can_view: boolean; can_edit: boolean };

type UserPrefsRow = {
  user_id: number;
  name: string;
  email: string;
  role: string;
  is_active: boolean;
  prefs: Record<string, Record<string, AccessRule | boolean>>;
};

type DraftMap = Record<number, Record<string, Record<string, AccessRule>>>;

function getInitials(name: string) {
  return name
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function avatarColor(name: string) {
  const colors = [
    "bg-indigo-500/20 text-indigo-300",
    "bg-violet-500/20 text-violet-300",
    "bg-emerald-500/20 text-emerald-300",
    "bg-sky-500/20 text-sky-300",
    "bg-amber-500/20 text-amber-300",
    "bg-rose-500/20 text-rose-300",
  ];
  let h = 0;
  for (let i = 0; i < name.length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
  return colors[Math.abs(h) % colors.length];
}

function normalizeItem(raw: AccessRule | boolean | undefined, defaultEdit: boolean): AccessRule {
  if (typeof raw === "boolean") return { can_view: raw, can_edit: raw && defaultEdit };
  if (raw && typeof raw === "object") {
    return { can_view: Boolean(raw.can_view), can_edit: Boolean(raw.can_edit) };
  }
  return { can_view: true, can_edit: defaultEdit };
}

function normalizePrefs(raw: Record<string, Record<string, AccessRule | boolean>>): Record<string, Record<string, AccessRule>> {
  const res: Record<string, Record<string, AccessRule>> = { columns: {}, bulk_tabs: {} };
  
  PRODUCT_COLUMNS.forEach((col) => {
    const rawVal = raw?.columns?.[col.key];
    res.columns[col.key] = normalizeItem(rawVal, col.editable);
  });

  BULK_TABS.forEach((tab) => {
    const rawVal = raw?.bulk_tabs?.[tab.key];
    res.bulk_tabs[tab.key] = normalizeItem(rawVal, true);
  });

  return res;
}

export default function ProductsAccessTab() {
  const [users, setUsers] = useState<UserPrefsRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [drafts, setDrafts] = useState<DraftMap>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [allPrefs, visibilityRows] = await Promise.all([
        api.userUiPrefs.getAll(),
        api.getVisibility().catch(() => []),
      ]);
      const productsAccessByUserId = new Map(
        (visibilityRows as any[]).map((row: any) => [
          Number(row.user_id),
          row.sections?.products?.can_view === true,
        ])
      );
      const data = productsAccessByUserId.size > 0
        ? allPrefs.filter((u) => productsAccessByUserId.get(Number(u.user_id)) === true)
        : allPrefs;
      setUsers(data);
      const d: DraftMap = {};
      data.forEach((u) => {
        d[u.user_id] = normalizePrefs(u.prefs);
      });
      setDrafts(d);
      setExpanded(data.length > 0 ? new Set([data[0].user_id]) : new Set());
    } catch (e: any) {
      setError(e.message || "Failed to load users");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggleField = (userId: number, section: "columns" | "bulk_tabs", key: string, field: "can_view" | "can_edit") => {
    setDrafts((prev) => {
      const userDraft = prev[userId] || normalizePrefs({});
      const cur = userDraft[section]?.[key] || { can_view: true, can_edit: true };
      const nextVal = !cur[field];

      const nextRule: AccessRule = { ...cur, [field]: nextVal };
      // If view disabled, disable edit as well
      if (field === "can_view" && !nextVal) nextRule.can_edit = false;
      // If edit enabled, enable view as well
      if (field === "can_edit" && nextVal) nextRule.can_view = true;

      return {
        ...prev,
        [userId]: {
          ...userDraft,
          [section]: {
            ...userDraft[section],
            [key]: nextRule,
          },
        },
      };
    });
    setSaved(false);
  };

  const setAllSection = (userId: number, section: "columns" | "bulk_tabs", field: "can_view" | "can_edit", value: boolean) => {
    setDrafts((prev) => {
      const userDraft = prev[userId] || normalizePrefs({});
      const items = section === "columns" ? PRODUCT_COLUMNS : BULK_TABS;
      const updatedSection = { ...userDraft[section] };

      items.forEach((item) => {
        const cur = updatedSection[item.key] || { can_view: true, can_edit: true };
        const nextRule = { ...cur, [field]: value };
        if (field === "can_view" && !value) nextRule.can_edit = false;
        if (field === "can_edit" && value) nextRule.can_view = true;
        updatedSection[item.key] = nextRule;
      });

      return {
        ...prev,
        [userId]: {
          ...userDraft,
          [section]: updatedSection,
        },
      };
    });
    setSaved(false);
  };

  const toggleExpand = (userId: number) => {
    setExpanded((prev) => {
      const n = new Set(prev);
      n.has(userId) ? n.delete(userId) : n.add(userId);
      return n;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      const items = Object.entries(drafts).map(([uid, prefs]) => ({
        user_id: Number(uid),
        prefs,
      }));
      await api.userUiPrefs.saveBatch(items as any);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e: any) {
      setError(e.message || "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  const filtered = users.filter(
    (u) =>
      u.name.toLowerCase().includes(search.toLowerCase()) ||
      u.email.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex flex-col gap-3">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
            Products Access Control
          </div>
          <div className="mt-0.5 text-xs text-dark-text3">
            Grant View and Edit permissions per user for Products columns & Bulk Push tabs
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="rounded-md border border-dark-border bg-dark-bg2 p-1.5 text-dark-text3 hover:bg-dark-bg hover:text-dark-text disabled:opacity-40"
            title="Refresh users"
           aria-busy={loading}>
            <RefreshCw size={13} />
          {loading && <span className="sr-only">Working…</span>}</button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loading}
            className="flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40"
           aria-busy={saving}>
            {saving ? (
              <Check size={11} className="text-emerald-400" />
            ) : saved ? (
              <Check size={11} className="text-emerald-400" />
            ) : (
              <Save size={11} />
            )}
            {saving ? "Saving..." : saved ? "Saved!" : "Save Changes"}
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      {/* Search */}
      <div className="relative">
        <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search users by name or email..."
          className="w-full rounded-md border border-dark-border bg-dark-bg2 py-1.5 pl-8 pr-3 text-xs text-dark-text placeholder:text-dark-text3 focus:border-indigo-500 focus:outline-none"
        />
      </div>

      {/* User list */}
      {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Products Access" kind="list" avatar rows={4} />}>{loading ? null : filtered.length === 0 ? (
        <div className="rounded-lg border border-dark-border bg-dark-bg3 py-6 text-center text-xs text-dark-text3">
          No users found
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {filtered.map((u) => {
            const isOpen = expanded.has(u.user_id);
            const userDraft = drafts[u.user_id] || normalizePrefs(u.prefs);
            return (
              <div
                key={u.user_id}
                className="rounded-xl border border-dark-border bg-dark-bg3 overflow-hidden"
              >
                {/* User row header */}
                <button
                  type="button"
                  onClick={() => toggleExpand(u.user_id)}
                  className="flex w-full items-center gap-3 px-3.5 py-3 hover:bg-dark-bg2/60 transition-colors"
                >
                  {/* Avatar */}
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${avatarColor(u.name)}`}
                  >
                    {getInitials(u.name)}
                  </div>
                  <div className="min-w-0 flex-1 text-left">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-dark-text truncate">
                        {u.name}
                      </span>
                      <span className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider bg-dark-bg2 text-dark-text3 border border-dark-border">
                        {u.role}
                      </span>
                      {!u.is_active && (
                        <span className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider bg-red-500/10 text-red-400 border border-red-500/20">
                          inactive
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-dark-text3 truncate">{u.email}</div>
                  </div>
                  {isOpen ? (
                    <ChevronDown size={14} className="text-dark-text3 shrink-0" />
                  ) : (
                    <ChevronRight size={14} className="text-dark-text3 shrink-0" />
                  )}
                </button>

                {/* Expanded: columns + tabs View & Edit matrix */}
                {isOpen && (
                  <div className="border-t border-dark-border px-4 py-3.5 grid gap-5 lg:grid-cols-2 bg-dark-bg2/30">
                    {/* Products Columns Matrix */}
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between pb-1 border-b border-dark-border/40">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-indigo-300">
                          Products Columns Access
                        </span>
                        <div className="flex items-center gap-2 text-[10px]">
                          <button
                            type="button"
                            onClick={() => setAllSection(u.user_id, "columns", "can_view", true)}
                            className="font-semibold text-indigo-400 hover:text-indigo-300"
                          >
                            All View
                          </button>
                          <span className="text-dark-text3">/</span>
                          <button
                            type="button"
                            onClick={() => setAllSection(u.user_id, "columns", "can_edit", true)}
                            className="font-semibold text-emerald-400 hover:text-emerald-300"
                          >
                            All Edit
                          </button>
                          <span className="text-dark-text3">/</span>
                          <button
                            type="button"
                            onClick={() => setAllSection(u.user_id, "columns", "can_view", false)}
                            className="font-semibold text-red-400 hover:text-red-300"
                          >
                            Clear
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1 max-h-[300px] overflow-y-auto pr-1">
                        {PRODUCT_COLUMNS.map((col) => {
                          const rule = userDraft.columns?.[col.key] || { can_view: true, can_edit: col.editable };
                          return (
                            <div
                              key={col.key}
                              className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 bg-dark-bg/60 border border-dark-border/40 hover:border-dark-border transition-colors"
                            >
                              <span className="text-xs text-dark-text2 font-medium truncate min-w-0 flex-1">
                                {col.label}
                              </span>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {/* View Toggle */}
                                <button
                                  type="button"
                                  onClick={() => toggleField(u.user_id, "columns", col.key, "can_view")}
                                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold border transition-colors ${
                                    rule.can_view
                                      ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-300"
                                      : "border-dark-border bg-dark-bg2 text-dark-text3 opacity-60 hover:opacity-100"
                                  }`}
                                  title={rule.can_view ? "View Allowed" : "View Hidden"}
                                >
                                  <Eye size={10} />
                                  <span>View</span>
                                </button>

                                {/* Edit Toggle (disabled if non-editable column) */}
                                <button
                                  type="button"
                                  onClick={() => col.editable && toggleField(u.user_id, "columns", col.key, "can_edit")}
                                  disabled={!col.editable}
                                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold border transition-colors ${
                                    !col.editable
                                      ? "border-dark-border bg-dark-bg3 text-dark-text3/40 cursor-not-allowed opacity-40"
                                      : rule.can_edit
                                      ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-300"
                                      : "border-dark-border bg-dark-bg2 text-dark-text3 opacity-60 hover:opacity-100"
                                  }`}
                                  title={!col.editable ? "Read-only column" : rule.can_edit ? "Edit Allowed" : "Edit Restricted"}
                                >
                                  <Edit2 size={10} />
                                  <span>Edit</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Bulk Push Tabs Matrix */}
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between pb-1 border-b border-dark-border/40">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-300">
                          Bulk Push Tabs Access
                        </span>
                        <div className="flex items-center gap-2 text-[10px]">
                          <button
                            type="button"
                            onClick={() => setAllSection(u.user_id, "bulk_tabs", "can_view", true)}
                            className="font-semibold text-indigo-400 hover:text-indigo-300"
                          >
                            All View
                          </button>
                          <span className="text-dark-text3">/</span>
                          <button
                            type="button"
                            onClick={() => setAllSection(u.user_id, "bulk_tabs", "can_edit", true)}
                            className="font-semibold text-emerald-400 hover:text-emerald-300"
                          >
                            All Edit
                          </button>
                          <span className="text-dark-text3">/</span>
                          <button
                            type="button"
                            onClick={() => setAllSection(u.user_id, "bulk_tabs", "can_view", false)}
                            className="font-semibold text-red-400 hover:text-red-300"
                          >
                            Clear
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1 max-h-[300px] overflow-y-auto pr-1">
                        {BULK_TABS.map((tab) => {
                          const rule = userDraft.bulk_tabs?.[tab.key] || { can_view: true, can_edit: true };
                          return (
                            <div
                              key={tab.key}
                              className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 bg-dark-bg/60 border border-dark-border/40 hover:border-dark-border transition-colors"
                            >
                              <span className="text-xs text-dark-text2 font-medium truncate min-w-0 flex-1">
                                {tab.label}
                              </span>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {/* View Toggle */}
                                <button
                                  type="button"
                                  onClick={() => toggleField(u.user_id, "bulk_tabs", tab.key, "can_view")}
                                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold border transition-colors ${
                                    rule.can_view
                                      ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-300"
                                      : "border-dark-border bg-dark-bg2 text-dark-text3 opacity-60 hover:opacity-100"
                                  }`}
                                  title={rule.can_view ? "Tab Visible" : "Tab Hidden"}
                                >
                                  <Eye size={10} />
                                  <span>View</span>
                                </button>

                                {/* Edit Toggle */}
                                <button
                                  type="button"
                                  onClick={() => toggleField(u.user_id, "bulk_tabs", tab.key, "can_edit")}
                                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold border transition-colors ${
                                    rule.can_edit
                                      ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-300"
                                      : "border-dark-border bg-dark-bg2 text-dark-text3 opacity-60 hover:opacity-100"
                                  }`}
                                  title={rule.can_edit ? "Bulk Actions Allowed" : "Bulk Actions Read-only"}
                                >
                                  <Edit2 size={10} />
                                  <span>Edit</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}</PageLoadingBoundary>}
    </div>
  );
}
