import { PopupHeader } from "../ui/PopupHeader";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Globe2, Plus, Settings2, Trash2, X } from "lucide-react";
import { api, type WorkfolioProductivityRule } from "../../lib/api";

type Classification = "productive" | "unproductive";
type MatchType = "domain" | "app" | "keyword";

export default function WorkfolioRulesModal({
  email,
  employeeName,
  onClose,
}: {
  email: string;
  employeeName: string;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<"employee" | "global">("employee");
  const [matchType, setMatchType] = useState<MatchType>("domain");
  const [values, setValues] = useState<Record<Classification, string>>({ productive: "", unproductive: "" });
  const [rules, setRules] = useState<WorkfolioProductivityRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [saving, setSaving] = useState<Classification | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.workfolio.getProductivityRules(email);
      setRules(result.rules || []);
    } catch (err: any) {
      setError(err?.message || err?.detail || "Unable to load productivity rules.");
    } finally {
      setLoading(false);
    }
  }, [email]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const visibleRules = useMemo(
    () => rules.filter((rule) => scope === "global" ? rule.scope === "global" : rule.employee_email === email),
    [email, rules, scope],
  );

  const addRule = async (classification: Classification) => {
    const value = values[classification].trim();
    if (!value) return;
    setSaving(classification);
    setError(null);
    try {
      await api.workfolio.createProductivityRule({
        employee_email: scope === "global" ? "" : email,
        classification,
        match_type: matchType,
        value,
      });
      setValues((current) => ({ ...current, [classification]: "" }));
      await load();
    } catch (err: any) {
      setError(err?.message || err?.detail || "Unable to save this rule.");
    } finally {
      setSaving(null);
    }
  };

  const updateRule = async (rule: WorkfolioProductivityRule, changes: { enabled: boolean }) => {
    setBusyId(rule.id);
    setError(null);
    try {
      const updated = await api.workfolio.updateProductivityRule(rule.id, changes);
      setRules((current) => current.map((item) => item.id === rule.id ? updated : item));
    } catch (err: any) {
      setError(err?.message || err?.detail || "Unable to update this rule.");
    } finally {
      setBusyId(null);
    }
  };

  const removeRule = async (rule: WorkfolioProductivityRule) => {
    setBusyId(rule.id);
    setError(null);
    try {
      await api.workfolio.deleteProductivityRule(rule.id);
      setRules((current) => current.filter((item) => item.id !== rule.id));
    } catch (err: any) {
      setError(err?.message || err?.detail || "Unable to delete this rule.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[10002] flex items-center justify-center p-4 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Productivity rules"
    >
      <div className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-dark-border2 bg-dark-bg2 shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <PopupHeader crumbs="Workfolio" kind={<span className="tm-pillbtn"><Settings2 size={14} />Rules</span>} title={<h2 className="tm-ttl">Productivity rules</h2>} subtitle="Viktor uses these rules for new screenshots only." review={{ kind: "productivity_rules", label: "Productivity rules" }} actions={<>
          <button type="button" onClick={onClose} className="rounded-lg border border-dark-border p-1.5 text-dark-text2 transition hover:text-dark-text" aria-label="Close productivity rules">
            <X className="h-4 w-4" />
          </button>
        </>} />

        <div className="space-y-5 p-5">
          <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
            <div>
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3">Apply to</p>
              <div className="flex rounded-xl border border-dark-border bg-dark-bg p-1">
                <button type="button" onClick={() => setScope("employee")} className={`flex-1 truncate rounded-lg px-3 py-2 text-xs font-semibold transition ${scope === "employee" ? "bg-sky-500/15 text-sky-200" : "text-dark-text3 hover:text-dark-text"}`}>
                  {employeeName}
                </button>
                <button type="button" onClick={() => setScope("global")} className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${scope === "global" ? "bg-sky-500/15 text-sky-200" : "text-dark-text3 hover:text-dark-text"}`}>
                  <Globe2 className="h-3.5 w-3.5" /> All employees
                </button>
              </div>
            </div>
            <label>
              <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-dark-text3">Rule checks</span>
              <select value={matchType} onChange={(event) => setMatchType(event.target.value as MatchType)} className="w-full rounded-xl border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text focus:border-sky-500 focus:outline-none">
                <option value="domain">Website / domain</option>
                <option value="app">Application</option>
                <option value="keyword">Visible keyword</option>
              </select>
            </label>
          </div>

          {error && <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</p>}

          <div className="grid gap-4 md:grid-cols-2">
            {(["productive", "unproductive"] as const).map((classification) => {
              const productive = classification === "productive";
              const tone = productive
                ? {
                    section: "border-emerald-500/25 bg-emerald-500/5",
                    title: "text-emerald-300",
                    add: "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25",
                  }
                : {
                    section: "border-rose-500/25 bg-rose-500/5",
                    title: "text-rose-300",
                    add: "bg-rose-500/15 text-rose-300 hover:bg-rose-500/25",
                  };
              const items = visibleRules.filter((rule) => rule.classification === classification);
              return (
                <section key={classification} className={`rounded-xl border p-4 ${tone.section}`}>
                  <div className="mb-3">
                    <h3 className={`text-xs font-bold uppercase tracking-wide ${tone.title}`}>{productive ? "Productive" : "Unproductive"}</h3>
                    <p className="mt-1 text-[11px] text-dark-text3">{productive ? "Allowed work tools and sites" : "Sites or activity unrelated to work"}</p>
                  </div>
                  <form className="mb-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); void addRule(classification); }}>
                    <input
                      value={values[classification]}
                      onChange={(event) => setValues((current) => ({ ...current, [classification]: event.target.value }))}
                      placeholder={matchType === "domain" ? "example.com" : matchType === "app" ? "Application name" : "Keyword"}
                      aria-label={`Add ${classification} rule`}
                      maxLength={160}
                      className="min-w-0 flex-1 rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text placeholder:text-dark-text3 focus:border-sky-500 focus:outline-none"
                    />
                    <button type="submit" disabled={!values[classification].trim() || saving !== null} className={`rounded-lg p-2 transition disabled:opacity-40 ${tone.add}`} aria-label={`Save ${classification} rule`}>
                      <Plus className="h-4 w-4" />
                    </button>
                  </form>
                  <div className="max-h-[164px] space-y-2 overflow-y-auto pr-1">
                    {loading && <p className="py-3 text-center text-xs text-dark-text3">Loading rules...</p>}
                    {!loading && items.length === 0 && <p className="rounded-lg border border-dashed border-dark-border px-3 py-3 text-center text-[11px] text-dark-text3">No {classification} rules</p>}
                    {items.map((rule) => (
                      <div key={rule.id} className="flex items-center gap-2 rounded-lg border border-dark-border bg-dark-bg px-2.5 py-2">
                        <div className="min-w-0 flex-1">
                          <p className={`truncate text-xs font-medium ${rule.enabled ? "text-dark-text" : "text-dark-text3 line-through"}`}>{rule.value}</p>
                          <p className="text-[10px] capitalize text-dark-text3">{rule.match_type}</p>
                        </div>
                        <button type="button" disabled={busyId === rule.id} onClick={() => void updateRule(rule, { enabled: !rule.enabled })} className={`rounded-md px-2 py-1 text-[10px] font-semibold ${rule.enabled ? "bg-emerald-500/10 text-emerald-300" : "bg-dark-bg3 text-dark-text3"}`} aria-label={`${rule.enabled ? "Disable" : "Enable"} ${rule.value}`}>
                          {rule.enabled ? "On" : "Off"}
                        </button>
                        <button type="button" disabled={busyId === rule.id} onClick={() => void removeRule(rule)} className="rounded-md p-1 text-dark-text3 transition hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-40" aria-label={`Delete ${rule.value}`}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>

          <p className="text-[11px] leading-5 text-dark-text3">
            Employee rules override an identical global rule. If no configured rule matches, Viktor marks the screenshot unclear and no alert image is saved.
          </p>
        </div>
      </div>
    </div>
  );
}
