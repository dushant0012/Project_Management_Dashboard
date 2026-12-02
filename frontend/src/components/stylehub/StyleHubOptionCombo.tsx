import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AddableCombo, type ComboOption } from "../customer-master/AddableCombo";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { styleHubMetadataApi, type StyleHubNamedOption } from "../../lib/stylehubMetadataApi";

export const ASSET_FIELD_CONTROL = "h-9 w-full min-w-0 rounded-md border border-dark-border bg-dark-bg px-2.5 text-xs font-semibold text-dark-text transition-colors duration-150 hover:border-dark-border2 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent";
type Kind = "vendors" | "asset-types";
type OptionCache = { values: StyleHubNamedOption[]; loaded: boolean; version: number; pending?: Promise<void> };
let session = "";
const caches: Record<Kind, OptionCache> = { vendors: { values: [], loaded: false, version: 0 }, "asset-types": { values: [], loaded: false, version: 0 } };
const subscribers = new Set<() => void>();
const notify = () => subscribers.forEach(listener => listener());
const subscribe = (listener: () => void) => { subscribers.add(listener); return () => { subscribers.delete(listener); }; };
const hiddenVendors = new Set(["b_49efkfkl2d", "b_av43xzgdd9"]);

function ensureSession() {
  const token = localStorage.getItem("tdo_token") ?? "";
  if (session === token) return;
  session = token;
  for (const kind of ["vendors", "asset-types"] as const) caches[kind] = { values: [], loaded: false, version: 0 };
}
const sameSession = (token: string) => token === (localStorage.getItem("tdo_token") ?? "");
function fetchOptions(kind: Kind, styleId: string, fresh = false) {
  return kind === "vendors"
    ? styleHubMetadataApi.vendors(styleId, fresh).then(result => result.options ?? result.vendors.map(name => ({ id: null, name, removable: false, usage_count: 0 })))
    : styleHubMetadataApi.customTypes(fresh).then(result => result.types);
}
function loadOptions(kind: Kind, styleId: string) {
  ensureSession();
  const cache = caches[kind];
  if (cache.loaded) return Promise.resolve();
  if (cache.pending) return cache.pending;
  const version = cache.version, token = session;
  cache.pending = fetchOptions(kind, styleId)
    .then(values => { if (caches[kind] !== cache || cache.version !== version || !sameSession(token)) return; cache.values = values; cache.loaded = true; notify(); })
    .finally(() => { cache.pending = undefined; });
  return cache.pending;
}

export function StyleHubOptionCombo({ kind, value, styleId = "", canEdit, onSave, compact = false }: {
  kind: Kind;
  value: string;
  styleId?: string;
  canEdit: boolean;
  onSave: (value: string) => Promise<void>;
  compact?: boolean;
}) {
  const values = useSyncExternalStore(subscribe, () => caches[kind].values);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<StyleHubNamedOption | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const editRef = useRef(canEdit);
  editRef.current = canEdit;
  useEffect(() => { editRef.current = canEdit; return () => { editRef.current = false; }; }, [canEdit]);
  const retryOptions = () => {
    if (!editRef.current) return;
    setError(""); setLoadError(false);
    void loadOptions(kind, styleId).catch(reason => { setLoadError(true); setError(reason instanceof Error ? reason.message : "Could not load options"); });
  };
  useEffect(() => { ensureSession(); notify(); if (canEdit) retryOptions(); }, [kind, styleId, canEdit]);
  const builtins = kind === "asset-types" ? ["Image", "Video"].map(name => ({ value: name, label: name, group: "Standard types" })) : [];
  const options: ComboOption[] = [...builtins, ...values.filter(option => kind === "vendors" ? !hiddenVendors.has(option.name.toLowerCase()) : !["image", "video"].includes(option.name.toLowerCase())).map(option => ({
    value: option.name, label: option.name, removable: option.removable && option.id !== null,
    group: option.removable ? "Added by your team" : "Catalog vendors",
  }))];
  const visibleValue = kind === "vendors" && hiddenVendors.has(value.toLowerCase()) ? "Master Products" : kind === "asset-types" && ["image", "video"].includes(value.toLowerCase()) ? value[0].toUpperCase() + value.slice(1).toLowerCase() : value;
  if (visibleValue && !options.some(option => option.value === visibleValue)) options.push({ value: visibleValue, label: visibleValue, group: "Current value" });
  const save = async (next: string) => {
    if (!editRef.current || saving) return;
    setError(""); setSaving(true);
    try { await onSave(next); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save"); }
    finally { setSaving(false); }
  };
  const remove = async () => {
    if (!deleting || deleting.id === null || !editRef.current) return;
    setDeleteBusy(true);
    const token = localStorage.getItem("tdo_token") ?? "";
    try {
      await styleHubMetadataApi.deleteOption(kind, deleting.id);
      if (!sameSession(token)) return;
      caches[kind].version += 1;
      caches[kind].values = caches[kind].values.filter(option => option.id !== deleting.id);
      notify(); setDeleting(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not remove option"); setDeleting(null); }
    finally { setDeleteBusy(false); }
  };
  return <div className="min-w-0" onClick={event => event.stopPropagation()}>
    <AddableCombo value={visibleValue} options={options} disabled={!canEdit || saving} onChange={next => { void save(next); }}
      portal preferCreateOnEnter confirmDelete={false}
      triggerClass={`${ASSET_FIELD_CONTROL} ${compact ? "!h-8 !text-[11px]" : ""}`}
      placeholder={kind === "vendors" ? "Select vendor" : "Select type"}
      searchPlaceholder={kind === "vendors" ? "Search or add a vendor…" : "Search or add a type…"}
      onCreate={!canEdit ? undefined : async name => {
        if (!editRef.current) return null;
        const token = localStorage.getItem("tdo_token") ?? "";
        try {
          setError(""); setLoadError(false);
          // Preserve the complete directory when creation starts before its first GET finishes.
          await loadOptions(kind, styleId);
          if (!sameSession(token) || !editRef.current) return null;
          const option = await styleHubMetadataApi.addOption(kind, name);
          if (!sameSession(token) || !editRef.current) return null;
          caches[kind].version += 1;
          caches[kind].loaded = true;
          caches[kind].values = [...caches[kind].values.filter(item => item.name.toLowerCase() !== option.name.toLowerCase()), option];
          notify(); return option.name;
        } catch (reason) { setLoadError(!caches[kind].loaded); setError(reason instanceof Error ? reason.message : "Could not add option"); return null; }
      }}
      onDelete={!canEdit ? undefined : async option => {
        if (!editRef.current) return false;
        const token = localStorage.getItem("tdo_token") ?? "";
        try {
          const current = await fetchOptions(kind, styleId, true);
          if (!sameSession(token) || !editRef.current) return false;
          const entry = current.find(item => item.name === option.value);
          if (entry?.removable) setDeleting(entry);
        } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not check option usage"); }
        return false;
      }} />
    {error && <p role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{error}{loadError && canEdit && <button type="button" onClick={retryOptions} className="ml-1 cursor-pointer rounded-md px-1 underline transition-colors duration-150 hover:bg-dark-bg3">Retry</button>}</p>}
    <ConfirmDialog open={!!deleting} title={`Remove ${deleting?.name ?? "option"}?`} size="md"
      detail={`${deleting?.usage_count ?? 0} asset${deleting?.usage_count === 1 ? " uses" : "s use"} this ${kind === "vendors" ? "vendor" : "type"}. Existing assets keep their text value.`}
      confirmLabel="Remove option" cancelLabel="Keep" busy={deleteBusy} canConfirm={canEdit}
      onConfirm={() => { void remove(); }} onCancel={() => { if (!deleteBusy) setDeleting(null); }} />
  </div>;
}

export function StyleHubVendorCombo(props: { styleId: string; value: string; canEdit: boolean; onSave: (value: string) => Promise<void>; compact?: boolean }) {
  return <StyleHubOptionCombo {...props} kind="vendors" />;
}

export function StyleHubColorCombo({ value, colors, canEdit, onSave, compact = false }: {
  value: string;
  colors: string[];
  canEdit: boolean;
  onSave: (value: string) => Promise<void>;
  compact?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const options: ComboOption[] = colors.map(color => ({ value: color, label: color }));
  if (value && !options.some(option => option.value.toLowerCase() === value.toLowerCase())) {
    options.push({ value, label: value, group: "Current value" });
  }
  const save = async (next: string) => {
    if (!canEdit || saving || next === value) return;
    setSaving(true); setError("");
    try { await onSave(next); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save color"); }
    finally { setSaving(false); }
  };
  return <div className="min-w-0" onClick={event => event.stopPropagation()}>
    <AddableCombo value={value} options={options} disabled={!canEdit || saving || colors.length === 0}
      onChange={next => { void save(next); }} portal searchable={colors.length > 8}
      triggerClass={`${ASSET_FIELD_CONTROL} ${compact ? "!h-8 !text-[11px]" : ""}`}
      placeholder={colors.length ? "Select color" : "No colors available"}
      searchPlaceholder="Search colors…" />
    {error && <p role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{error}</p>}
  </div>;
}
