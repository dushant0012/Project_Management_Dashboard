import { PopupHeader } from "../ui/PopupHeader";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Settings2, X } from "lucide-react";
import { api, type ShipStationPolicy, type ShipStationPolicyResponse } from "../../lib/api";
import { parseHolidays, parseStoreMapping } from "./policyForm";

const CONTROL = "mt-1 w-full rounded-md border border-dark-border2 bg-dark-bg px-3 py-2 text-sm text-dark-text focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:opacity-60";
const ACTION = "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md border border-dark-border2 bg-dark-bg2 px-3 text-xs font-semibold text-dark-text transition-colors duration-150 hover:bg-dark-bg3 focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50";
type NumericField = "ready_to_label_business_days" | "label_to_acceptance_business_days" | "no_movement_days" | "inventory_followup_business_days" | "fresh_minutes" | "max_stale_hours";
const NUMBERS: { key: NumericField; label: string; unit: string; min: number }[] = [
  { key: "ready_to_label_business_days", label: "Ready to ship → label", unit: "business days; 0 means the next eligible cutoff", min: 0 },
  { key: "label_to_acceptance_business_days", label: "Label → carrier acceptance", unit: "business days", min: 0 },
  { key: "no_movement_days", label: "No shipment movement", unit: "calendar days", min: 0 },
  { key: "inventory_followup_business_days", label: "Inventory hold follow-up", unit: "business days", min: 0 },
  { key: "fresh_minutes", label: "Source freshness", unit: "minutes", min: 1 },
  { key: "max_stale_hours", label: "Maximum last-good age", unit: "hours", min: 1 },
];

export default function RulesDrawer({ canEdit, onClose, onSaved }: { canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const [response, setResponse] = useState<ShipStationPolicyResponse | null>(null);
  const [draft, setDraft] = useState<ShipStationPolicy | null>(null);
  const [holidays, setHolidays] = useState("");
  const [stores, setStores] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    if (!canEdit) {
      setLoading(false); setResponse(null); setDraft(null);
      return;
    }
    void api.getShipStationPolicy().then(result => {
      if (!active) return;
      setResponse(result); setDraft(result.policy);
      setHolidays(result.policy.holidays.join("\n"));
      setStores(Object.entries(result.policy.configured_stores).map(([store, id]) => `${store} = ${id}`).join("\n"));
    }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Could not load rules."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version, canEdit]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    return () => previous?.focus();
  }, []);
  const change = <K extends keyof ShipStationPolicy>(key: K, value: ShipStationPolicy[K]) => setDraft(previous => previous && ({ ...previous, [key]: value,
    ...(key === "confirmed_defaults" ? {} : { confirmed_defaults: previous.confirmed_defaults.filter(field => field !== key) }) }));
  const confirmDefault = (key: string, checked: boolean) => {
    if (!draft) return;
    change("confirmed_defaults", checked ? [...new Set([...draft.confirmed_defaults, key])] : draft.confirmed_defaults.filter(item => item !== key));
  };
  const field = (key: keyof ShipStationPolicy, label: string, children: ReactNode) => {
    const unconfirmed = Boolean(response && draft && response.confirmable_fields.includes(key) && !draft.confirmed_defaults.includes(key) && JSON.stringify(draft[key]) === JSON.stringify(response.defaults[key]));
    return <div className="min-w-0 space-y-1" key={key}>
      <div className="text-xs font-semibold text-dark-text">{label}</div>
      {unconfirmed && <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300">Default, confirm with owner</p>}
      {children}
      {response?.confirmable_fields.includes(key) && <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[11px] text-dark-text2"><input type="checkbox" checked={draft?.confirmed_defaults.includes(key) || false} disabled={!canEdit || saving} onChange={event => confirmDefault(key, event.target.checked)} className="h-4 w-4 accent-dark-accent" />Owner confirmed this setting</label>}
    </div>;
  };
  const save = async () => {
    if (!draft || !response || !canEditRef.current || saving) return;
    setError("");
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: draft.timezone });
      if (!draft.business_days.length) throw new Error("Choose at least one business day.");
      const { auto_reconcile_enabled: _auto, ...policy } = draft;
      const payload = { ...policy, holidays: parseHolidays(holidays), configured_stores: parseStoreMapping(stores) };
      setSaving(true);
      const saved = await api.saveShipStationPolicy(payload, response.revision);
      setResponse(saved); setDraft(saved.policy); onSaved(); onClose();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save rules."); }
    finally { setSaving(false); }
  };

  return createPortal(<div className="tdo-dialog-scrim fixed inset-0 z-[10000] flex justify-end bg-black/30" onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="shipstation-rules-title" className="flex h-full min-h-0 w-full max-w-xl flex-col border-l border-dark-border bg-dark-bg2 text-dark-text shadow-xl"
      onKeyDown={event => {
        if (event.key === "Escape") { event.stopPropagation(); if (!saving) onClose(); }
        if (event.key !== "Tab") return;
        const nodes = panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]');
        if (!nodes?.length) return;
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }}>
      <PopupHeader review={{ kind: "exception_rules", label: "Exception rules" }} crumbs="Action queue" kind={<span className="tm-pillbtn"><Settings2 size={13} />Rules</span>}
        title={<h2 id="shipstation-rules-title" className="tm-ttl">Exception rules</h2>}
        subtitle="Shipping promises, business calendar and source checks"
        actions={<button ref={closeButton} type="button" aria-label="Close rules" disabled={saving} onClick={onClose} className={`${ACTION} !px-3`}><X size={16} /></button>} />
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4 sm:p-5">
          {!canEdit && <p className="rounded-md border border-dark-border bg-dark-bg3 p-3 text-xs text-dark-text2">Edit permission is required to view or configure shipping rules. Ask an administrator or editor to complete setup.</p>}
          {loading ? <p role="status" className="text-sm text-dark-text2">Loading rules…</p> : draft && <>
            <div className="grid gap-4 sm:grid-cols-2">
              {field("timezone", "Shipping timezone", <input aria-label="Shipping timezone" required value={draft.timezone} onChange={event => change("timezone", event.target.value)} disabled={!canEdit || saving} className={CONTROL} />)}
              {field("daily_ship_cutoff", "Daily shipping cutoff", <input aria-label="Daily shipping cutoff" type="time" required value={draft.daily_ship_cutoff} onChange={event => change("daily_ship_cutoff", event.target.value)} disabled={!canEdit || saving} className={CONTROL} />)}
            </div>
            {field("business_days", "Business days", <div className="flex flex-wrap gap-2">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day, index) => <label key={day} className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border border-dark-border px-2 text-xs"><input type="checkbox" checked={draft.business_days.includes(index)} disabled={!canEdit || saving} onChange={event => change("business_days", event.target.checked ? [...draft.business_days, index].sort() : draft.business_days.filter(value => value !== index))} className="accent-dark-accent" />{day}</label>)}</div>)}
            {field("holidays", "Holidays", <><textarea aria-label="Holidays" rows={3} value={holidays} onChange={event => { setHolidays(event.target.value); confirmDefault("holidays", false); }} disabled={!canEdit || saving} placeholder="YYYY-MM-DD, one date per line" className={CONTROL} /><p className="text-[11px] text-dark-text2">Local calendar dates when the shipping team is closed.</p></>)}
            <div className="grid gap-4 sm:grid-cols-2">{NUMBERS.map(({ key, label, unit, min }) => field(key, label, <><input aria-label={label} type="number" min={min} step={1} required value={Number.isFinite(draft[key]) ? draft[key] : ""} onChange={event => change(key, event.target.valueAsNumber)} disabled={!canEdit || saving} className={CONTROL} /><p className="text-[11px] text-dark-text2">{unit}</p></>))}</div>
            {field("priority_escalation", "Escalation after a missed deadline", <div className="grid gap-3 sm:grid-cols-2">{(["overdue_high_hours", "overdue_critical_hours"] as const).map(key => <label key={key} className="text-xs text-dark-text2">{key === "overdue_high_hours" ? "High after (hours)" : "Critical after (hours)"}<input type="number" min={0} step={1} required value={Number.isFinite(draft.priority_escalation[key]) ? draft.priority_escalation[key] : ""} disabled={!canEdit || saving} onChange={event => change("priority_escalation", { ...draft.priority_escalation, [key]: event.target.valueAsNumber })} className={CONTROL} /></label>)}</div>)}
            {field("configured_stores", "ShipStation store IDs", <><textarea aria-label="ShipStation store IDs" rows={4} value={stores} onChange={event => setStores(event.target.value)} disabled={!canEdit || saving} placeholder="TDO = 12345" className={`${CONTROL} font-mono`} /><p className="text-[11px] text-dark-text2">One store per line: TDO = 12345. Use the actual store IDs from ShipStation; coverage remains unverified until every configured store is checked.</p></>)}
            {field("auto_reconcile_enabled", "Automatic reconciliation", <p className="rounded-md border border-dark-border bg-dark-bg3 p-3 text-xs text-dark-text2">{draft.auto_reconcile_enabled ? "Enabled. Current delivery and cancellation evidence can close old exceptions while preserving their history." : "Disabled. An administrator must review the closure preview in Data review before enabling automatic closures."}</p>)}
          </>}
          {error && <div role="alert" className="rounded-md border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">{error}<button type="button" disabled={saving} onClick={() => setVersion(value => value + 1)} className="ml-2 cursor-pointer font-semibold underline">Reload rules</button></div>}
        </div>
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-dark-border p-4"><span className="text-[11px] text-dark-text2">{response ? `Revision ${response.revision}${response.updated_by ? ` · ${response.updated_by}` : ""}` : ""}</span><button type="submit" disabled={!draft || !canEdit || loading || saving} className={`${ACTION} !border-dark-accent !bg-dark-accent !text-white`}>{saving ? "Saving…" : "Save rules"}</button></footer>
      </form>
    </div>
  </div>, document.body);
}
