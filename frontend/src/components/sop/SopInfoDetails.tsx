import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Eye, Pencil, Repeat, User } from "lucide-react";
import { AddableCombo } from "../customer-master/AddableCombo";
import type { SopTaskInformation } from "../../types/sopTaskInfo";

type InfoValues = Required<Pick<SopTaskInformation, "description" | "owner" | "spot_checker" | "frequency" | "escalation_owner">>;
const fields = [
  { key: "owner" as const, label: "Assignee", Icon: User, tone: "text-indigo-500 bg-indigo-500/10" },
  { key: "spot_checker" as const, label: "Spot Checker", Icon: Eye, tone: "text-sky-500 bg-sky-500/10" },
  { key: "frequency" as const, label: "Often", Icon: Repeat, tone: "text-violet-500 bg-violet-500/10" },
  { key: "escalation_owner" as const, label: "Escalate To", Icon: AlertTriangle, tone: "text-amber-600 bg-amber-500/10" },
];

export default function SopInfoDetails({ values, escalationLabel, owners, frequencies, canEdit, saving, onSave, between }: {
  values: InfoValues; escalationLabel: string; owners: string[]; frequencies: string[];
  canEdit: boolean; saving: boolean; onSave: (patch: SopTaskInformation) => Promise<void>; between?: ReactNode;
}) {
  const [storedDraft, setDraft] = useState<InfoValues | null>(null);
  const draft = canEdit ? storedDraft : null;
  const editAccess = useRef(canEdit);
  editAccess.current = canEdit;
  const [baseline, setBaseline] = useState(values);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!canEdit) { setDraft(null); setError(""); setSaved(false); }
  }, [canEdit]);
  const save = async () => {
    if (!editAccess.current || !draft || saving) return;
    const patch = Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== baseline[key as keyof InfoValues]));
    try { setError(""); await onSave(patch); if (editAccess.current) { setDraft(null); setSaved(true); } }
    catch (err) { if (editAccess.current) setError(err instanceof Error ? err.message : "Could not save information. Please try again."); }
  };
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="text-sm font-semibold text-dark-text">Task information</h3><p className="mt-1 text-xs text-dark-text3">Assignment and frequency stay in sync with Activity.</p></div>
      {canEdit && !draft && <button type="button" disabled={saving} onClick={() => { setBaseline(values); setDraft({ ...values }); setError(""); setSaved(false); }} className="inline-flex items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2 text-xs font-semibold text-dark-text hover:border-indigo-400 disabled:opacity-50"><Pencil size={13} />Edit information</button>}
      {saved && !draft && <span role="status" className="inline-flex items-center gap-1.5 text-xs text-emerald-600"><Check size={13} />Information saved</span>}
    </div>
    {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
    <div>
      <label htmlFor={draft ? "sop-info-description" : undefined} className="mb-2 block text-[10px] font-bold uppercase tracking-wide text-indigo-500 dark:text-indigo-300">Description</label>
      {draft ? <textarea id="sop-info-description" value={draft.description} disabled={saving || !canEdit} onChange={e => setDraft({ ...draft, description: e.target.value })} rows={4} className="w-full resize-y rounded-lg border border-dark-border bg-dark-bg2 px-4 py-3 text-sm text-dark-text outline-none focus:border-indigo-400" />
        : <p className="whitespace-pre-wrap rounded-lg border border-dark-border/40 bg-dark-bg2/60 px-4 py-3 text-sm leading-relaxed text-dark-text2">{values.description || "No description added."}</p>}
    </div>
    {between}
    <div className="border-t border-dark-border/60" />
    <div>
      <div className="mb-2.5 text-[10px] font-bold uppercase tracking-wide text-indigo-500 dark:text-indigo-300">Details</div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {fields.map(({ key, label, Icon, tone }) => <div key={key} className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5">
          <div className="flex items-center gap-2.5"><span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${tone}`}><Icon size={13} /></span><div className="min-w-0 flex-1">
            <label htmlFor={draft ? `sop-info-${key}` : undefined} className="block text-[9px] font-semibold uppercase tracking-wider text-dark-text3">{label}</label>
            {!draft && <div className="mt-0.5 truncate text-xs font-medium text-dark-text" title={key === "escalation_owner" ? escalationLabel : values[key]}>{(key === "escalation_owner" ? escalationLabel : values[key]) || "Unassigned"}</div>}
          </div></div>
          {draft && <div className="mt-2"><AddableCombo id={`sop-info-${key}`} value={draft[key]} disabled={saving || !canEdit} onChange={value => setDraft({ ...draft, [key]: value })}
            placeholder={key === "frequency" ? "Select frequency" : "Select a person"} searchPlaceholder={key === "frequency" ? "Search frequency..." : "Search or add a name..."}
            triggerClass="h-9 w-full rounded-md border border-dark-border bg-dark-bg2 px-2 text-left text-xs text-dark-text focus:border-indigo-400"
            options={[...(key === "frequency" ? [] : [{ value: "", label: key === "escalation_owner" ? "Follow assignee" : "Unassigned" }]), ...Array.from(new Set([...(key === "frequency" ? frequencies : owners), draft[key]].filter(Boolean))).map(value => ({ value, label: value }))]}
            onCreate={key === "frequency" ? undefined : async name => name.trim() || null} /></div>}
        </div>)}
      </div>
    </div>
    {draft && <div className="flex items-center justify-end gap-2 border-t border-dark-border pt-4">
      <button type="button" disabled={saving} onClick={() => { setDraft(null); setError(""); }} className="rounded-lg border border-dark-border px-4 py-2 text-xs font-semibold text-dark-text disabled:opacity-50">Cancel</button>
      <button type="button" disabled={saving || !canEdit} onClick={() => void save()} className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50" aria-busy={saving}>{<Check size={13} />}{saving ? "Saving..." : "Save changes"}</button>
    </div>}
  </>;
}
