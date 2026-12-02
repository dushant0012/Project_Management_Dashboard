import { useMemo, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { ChoiceMenu } from "../../task_management/ui";
import { WorkPopup } from "../../task_management/popup/WorkPopup";
import { AuditField, Item } from "../types";
import { PRIORITIES, PRIORITY_COLOR, GroupKey, GROUP, GROUP_OF } from "../config";
import { tone } from "../helpers";
import { PriorityPill } from "../views/cells";

export function NewCheck({ items, fields, subcategories, defaultGroup, onCancel, onCreate }: {
  items: Item[]; fields: AuditField[]; subcategories: string[]; defaultGroup: GroupKey | "all";
  onCancel: () => void; onCreate: (values: Record<string, string>) => Promise<boolean>;
}) {
  const suggested = useMemo(() => nextCode(items), [items]);
  const firstSub = defaultGroup === "all" ? "" : subcategories.find((s) => GROUP_OF[s] === defaultGroup) ?? "";
  const [values, setValues] = useState<Record<string, string>>(() => ({
    code: suggested, main_category: items[0]?.data.main_category || "Merchant Center", subcategory: firstSub, priority: "High",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: string, value: string) => { setError(""); setValues((prev) => ({ ...prev, [key]: value })); };
  const longFields = fields.filter((f) => f.kind === "long");
  const submit = async () => {
    if (!(values.check || "").trim()) { setError("Describe what to check first."); return; }
    if (items.some((i) => i.data.code && i.data.code === values.code.trim())) { setError(`${values.code} is already used. Pick another ID.`); return; }
    setBusy(true);
    const ok = await onCreate(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)));
    setBusy(false);
    if (!ok) setError("Couldn't add the check. Try again.");
  };
  return (
    <WorkPopup ariaLabel="New audit check" onClose={onCancel}
      crumbs={<><span>Audit</span><ChevronRight size={13} aria-hidden /><span>New check</span></>}
      kind={<span className="tm-pillbtn"><Plus size={13} />New</span>} title={<h2 className="tm-ttl">New audit check</h2>}
      tabs={[]} activeTab="" onTab={() => undefined}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }} autoComplete="off">
        <div className="tm-atiles">
          <div className="tm-atile" style={tone("#64748B", "--t")} title="Given automatically, can't be changed"><span>ID</span>
            <b aria-label="ID">{values.code}</b></div>
          <label className="tm-atile" style={tone("#579BFC", "--t")}><span>Main category</span>
            <input value={values.main_category ?? ""} maxLength={120} onChange={(e) => set("main_category", e.target.value)} aria-label="Main category" /></label>
          <div className="tm-atile" style={tone(values.subcategory ? GROUP[GROUP_OF[values.subcategory] ?? "mon"].color : "#00C875", "--t")}><span>Subcategory</span>
            <ChoiceMenu label="Subcategory" value={values.subcategory ?? ""} options={["", ...subcategories]} onPick={(s) => set("subcategory", s)}
              render={(s) => <span className="tm-srcopt">{s || "Choose…"}</span>} /></div>
          <div className="tm-atile" style={tone(PRIORITY_COLOR[values.priority] ?? "#A0A3B1", "--t")}><span>Priority</span>
            <ChoiceMenu label="Priority" value={values.priority ?? "High"} options={PRIORITIES as readonly string[]} onPick={(p) => set("priority", p)} render={(p) => <PriorityPill value={p} />} /></div>
        </div>
        <div className="tm-afform">
          {longFields.map((f, i) => (
            <label key={f.key} className="tm-ftile" style={tone(["#6161FF", "#00A9FF", "#A25DDC", "#00C875"][i % 4], "--t")}>
              <span className="tm-fl"><span>{f.label}{f.key === "check" ? " *" : ""}</span><small className="tm-muted">{(values[f.key] || "").length.toLocaleString()} / 20,000</small></span>
              <textarea rows={4} maxLength={20000} value={values[f.key] ?? ""} placeholder={`Add ${f.label.toLowerCase()}…`} onChange={(e) => set(f.key, e.target.value)} />
            </label>
          ))}
        </div>
        {error && <p className="tm-limit" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="tm-btn ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="tm-btn" disabled={busy}><Plus size={15} aria-hidden />{busy ? "Adding…" : "Create check"}</button>
        </div>
      </form>
    </WorkPopup>
  );
}

/** Next free ID in the sheet's own pattern (MC-052 → MC-053). */
export function nextCode(items: Item[]): string {
  const codes = items.map((i) => /^([A-Za-z]+)-(\d+)$/.exec(i.data.code || "")).filter((m): m is RegExpExecArray => Boolean(m));
  if (!codes.length) return "MC-001";
  const prefix = codes[0][1];
  const width = codes[0][2].length;
  const max = Math.max(...codes.filter((m) => m[1] === prefix).map((m) => Number(m[2])));
  return `${prefix}-${String(max + 1).padStart(width, "0")}`;
}
