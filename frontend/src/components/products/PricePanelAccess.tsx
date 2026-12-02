import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, Pencil, RefreshCw, Save, Search, Shield, X } from "lucide-react";
import { api } from "../../lib/api";
import { changedAccessRules } from "../../lib/pageAccess";
import type { VisibilityUserRules } from "../../types";
import { useEscapeLayer } from "../task_management/escape";

export default function PricePanelAccess({ onClose }: { onClose: () => void }) {
  const [users, setUsers] = useState<VisibilityUserRules[]>([]);
  const [baseline, setBaseline] = useState<VisibilityUserRules[]>([]);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEscapeLayer(onClose);
  useEffect(() => {
    let cancelled = false;
    api.getVisibility().then(rows => {
      if (cancelled) return;
      setUsers(rows); setBaseline(rows);
    }).catch(err => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, []);
  const toggle = (id: number, field: "view" | "edit", enabled: boolean) => {
    setSaved(false);
    setUsers(rows => rows.map(user => {
      if (user.user_id !== id || user.role === "admin" || (field === "edit" && enabled && !user.sections.products?.can_edit)) return user;
      const access = { ...user.sections.products };
      if (enabled) {
        access.can_feature_products_price = true;
        access.can_sub_edit_push = true;
        access.can_sub_edit_push_view_price = true;
      }
      if (field === "view") {
        access.can_feature_products_price = enabled;
        if (!enabled) access.can_feature_products_edit_price = false;
      } else {
        access.can_feature_products_edit_price = enabled;
        if (enabled) {
          access.can_sub_edit_push_edit_price = true;
          access.can_sub_edit_prices = true;
        }
      }
      return { ...user, sections: { ...user.sections, products: access } };
    }));
  };
  const save = async () => {
    setBusy(true); setError(""); setSaved(false);
    try {
      await api.updateVisibility(changedAccessRules(users, baseline, ["products"]));
      const rows = await api.getVisibility();
      setUsers(rows); setBaseline(rows); setSaved(true);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save access. Reload and try again."); }
    finally { setBusy(false); }
  };
  const visibleUsers = users.filter(user => user.is_active !== false && (user.role === "admin" || user.sections.products?.can_view) && `${user.name} ${user.email}`.toLowerCase().includes(search.toLowerCase()));
  const pill = "inline-flex items-center justify-center gap-1 rounded border px-2.5 py-1 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed";
  return createPortal(<div className="tdo-dialog-scrim fixed inset-0 z-[160] flex items-center justify-center p-3 sm:p-6" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-labelledby="price-access-title" className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 text-dark-text shadow-2xl" onClick={event => event.stopPropagation()}>
      <header className="flex items-center gap-3 border-b border-dark-border px-5 py-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-500/20 bg-indigo-500/10 text-indigo-500"><Shield size={19} /></span>
        <div className="min-w-0 flex-1"><h2 id="price-access-title" className="text-sm font-semibold">Price access control</h2><p className="mt-1 text-xs text-dark-text3">Manage who can view the Price panel and edit or push prices.</p></div>
        <button type="button" aria-label="Close price access" onClick={onClose} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3"><X size={17} /></button>
      </header>
      <div className="px-5 pb-3 pt-4">
        <div className="relative"><Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input aria-label="Search price access users" placeholder="Search users by name or email…" value={search} onChange={event => setSearch(event.target.value)} className="input-field h-9 w-full !pl-9 text-xs" /></div>
        {error && <p role="alert" className="mt-3 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-500">{error}</p>}
        {busy && <p role="status" className="mt-3 flex items-center gap-2 text-xs text-dark-text3"><RefreshCw size={13} className="animate-spin" />Loading / saving access…</p>}
      </div>
      <div className="min-h-0 space-y-2 overflow-y-auto px-5 pb-5">
        {visibleUsers.map(user => {
          const admin = user.role === "admin", access = user.sections.products;
          const view = admin || Boolean(access?.can_feature_products_price && access.can_sub_edit_push_view_price);
          const edit = admin || Boolean(view && access?.can_edit && access.can_feature_products_edit_price && access.can_sub_edit_push_edit_price);
          const locked = admin || busy;
          const editLocked = locked || !access?.can_edit;
          return <section key={user.user_id} className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg/60">
            <div className="flex w-full flex-wrap items-center gap-3 bg-slate-100/70 px-4 py-3 dark:bg-dark-bg3/60">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">{user.name.split(" ").filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase()}</span>
              <span className="min-w-0 flex-1"><span className="flex items-center gap-2"><span className="truncate text-xs font-medium">{user.name}</span><span className="rounded border border-dark-border bg-dark-bg2 px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wider text-dark-text3">{admin ? "Admin" : "User"}</span></span><span className="mt-0.5 block truncate text-[10px] text-dark-text3">{user.email}</span></span>
              <span className={`hidden rounded-md px-2 py-1 text-[10px] sm:inline ${edit ? "bg-emerald-500/10 text-emerald-600" : view ? "bg-indigo-500/10 text-indigo-500" : "bg-dark-bg3 text-dark-text3"}`}>{admin ? "Full access" : edit ? "View & Edit" : view ? "View only" : "No access"}</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button type="button" aria-label={`View Price: ${user.name}`} aria-pressed={view} disabled={locked} onClick={() => toggle(user.user_id, "view", !view)} className={`${pill} ${view ? "border-indigo-400/70 bg-indigo-500/20 text-indigo-600 dark:text-indigo-300" : "border-dark-border text-dark-text3 hover:bg-dark-bg3"}`}><Eye size={11} />View</button>
                  <button type="button" aria-label={`Edit Price: ${user.name}`} aria-pressed={edit} disabled={editLocked} title={!admin && !access?.can_edit ? "Enable Products edit access in Admin first" : undefined} onClick={() => toggle(user.user_id, "edit", !edit)} className={`${pill} ${edit ? "border-emerald-400/70 bg-emerald-400/60 text-emerald-900 dark:text-emerald-100" : "border-dark-border text-dark-text3 hover:bg-dark-bg3"} ${editLocked && !admin ? "opacity-40" : ""}`}><Pencil size={11} />Edit</button>
                </div>
            </div>
          </section>;
        })}
        {!busy && visibleUsers.length === 0 && <p className="rounded-xl border border-dashed border-dark-border py-10 text-center text-xs text-dark-text3">{search ? "No users match your search." : "No users with Products access."}</p>}
      </div>
      <footer className="flex items-center justify-end gap-3 border-t border-dark-border px-5 py-4">{saved && <span role="status" className="mr-auto text-xs text-emerald-600">Access saved</span>}<button type="button" className="btn-secondary" onClick={onClose}>Close</button><button type="button" className="btn-primary inline-flex items-center gap-2" disabled={busy || users.length === 0} onClick={() => void save()}><Save size={13} />Save access</button></footer>
    </section>
  </div>, document.body);
}
