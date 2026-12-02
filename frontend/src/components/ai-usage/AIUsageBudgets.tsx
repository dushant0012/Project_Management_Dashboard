import { useEffect, useRef, useState } from "react";
import { Info, Wallet, X } from "lucide-react";
import { railTone } from "../../lib/railTones";

type Budget = { month: string; currency: string; amount: string; warning_percent: number };
type BudgetData = {
  budgets: Budget[];
  costs: { currency: string; total: string }[];
  total_records: number;
  unknown_cost_records: number;
  connections: { status: string; stale: boolean }[];
  subscriptions: { provider: string; provider_name: string; monthly_usd: string }[];
};
const money = (amount: number | string, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amount));

export default function AIUsageBudgets({ data, month, currency, loading, filtered, onSave }: {
  data: BudgetData; month: string; currency: string; loading: boolean; filtered: boolean;
  onSave: (budget: Budget) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const [amount, setAmount] = useState("");
  const [warning, setWarning] = useState(80);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const budget = data.budgets.find(b => b.month === month && b.currency === currency);
  const limit = budget ? Number(budget.amount) : null;
  const cost = data.costs.find(c => c.currency === currency);
  const spend = cost ? Number(cost.total) : null;
  const percent = limit && spend !== null ? spend / limit * 100 : null;
  const warningPercent = budget?.warning_percent ?? 80;
  const incomplete = data.connections.some(c => c.stale || !["connected", "partial"].includes(c.status)) || data.unknown_cost_records > 0;
  const monthLabel = new Date(`${month}-01T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  useEffect(() => { dialog.current?.close(); }, [month, currency]);
  const openEditor = () => {
    setAmount(budget?.amount ?? ""); setWarning(warningPercent); setError("");
    dialog.current?.showModal();
  };
  const thresholdPill = (target: number) => {
    const known = percent !== null && !loading;
    const triggered = known && percent >= target;
    return <span className={`ai-pill ${known ? triggered ? "warn" : "good" : ""}`}>
      {target}% · {loading ? "Updating" : !budget ? "Budget not set" : !known ? "Usage unavailable" : triggered ? "Triggered" : "Below threshold"}
    </span>;
  };
  return <>
    <div className="ai-budget-summary-grid">
      <section className="card ai-budget-summary" aria-busy={loading}>
        <div className="ai-section-head"><h2>Workspace budget</h2><button ref={editButton} className="ai-link" disabled={loading} onClick={openEditor}>Edit budget</button></div>
        <div className="ai-budget-amount"><strong>{loading ? "Updating…" : spend === null ? "Not reported" : money(spend, currency)}</strong><span>{limit !== null ? `of ${money(limit, currency)}` : "Budget not set"}</span></div>
        <div className="ai-progress ai-budget-meter" role="progressbar" aria-label="Budget used" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={!loading && percent !== null ? Math.min(percent, 100) : undefined}
          aria-valuetext={loading ? "Updating usage" : percent === null ? "Set a budget and load usage to calculate progress" : `${percent.toFixed(1)}% used`}>
          <span style={{ width: `${!loading && percent !== null ? Math.min(percent, 100) : 0}%`, background: percent !== null && percent >= 100 ? "rgb(var(--danger))" : percent !== null && percent >= warningPercent ? "rgb(var(--warning))" : undefined }} />
        </div>
        <p className="ai-budget-remaining">{loading ? "Loading the selected month's usage…" : percent !== null && limit !== null && spend !== null ? `${percent.toFixed(1)}% used · ${money(Math.max(0, limit - spend), currency)} remaining${spend > limit ? ` · ${money(spend - limit, currency)} over budget` : ""}` : !budget ? "Set your monthly budget with Edit budget to track remaining spend." : "No usage value reported in this currency for the current selection."}</p>
        <div className="ai-budget-thresholds"><div><span>Early warning threshold</span>{thresholdPill(warningPercent)}</div><div><span>Budget threshold</span>{thresholdPill(100)}</div></div>
        <p className="ai-footnote">{monthLabel} · {filtered ? "Filters change the spending shown; the budget remains workspace-wide." : "Workspace-wide monthly budget."} Usage includes estimates. Fixed plan allocations are separate. No alerts are sent.</p>
        {incomplete && <p className="ai-warning ai-footnote">Some usage is missing or stale. Available amounts may not represent the complete month's spending.</p>}
      </section>
      <section className="card ai-renewals"><h2>Upcoming renewals</h2>
        {data.subscriptions.length ? data.subscriptions.map(plan => {
          const tone = railTone(`/ai-usages/${plan.provider}`);
          return <div className="ai-renewal-row" key={plan.provider}><span className={`ai-renewal-icon ${tone.pill} ${tone.icon}`}><Wallet size={19}/></span><div><strong>{plan.provider_name}</strong><small>Renewal date: Not configured</small></div><strong>{money(plan.monthly_usd, "USD")}<small>Monthly plan</small></strong></div>;
        }) : <p className="ai-renewal-empty">No subscription renewals configured.</p>}
        <p className="ai-footnote">Configured monthly fees are independent of filters. Renewal dates have not been supplied by the connected sources.</p>
      </section>
    </div>
    <div className="ai-banner ai-budget-advisory"><Info size={17}/><p><strong>Advisory budgets.</strong> Thresholds highlight spending; they do not stop provider usage or disable accounts.</p></div>
    <dialog ref={dialog} className="card ai-budget-dialog" aria-labelledby="ai-budget-dialog-title" onClose={()=>editButton.current?.focus()} onCancel={event=>{if(saving)event.preventDefault()}}>
      <div className="ai-section-head"><h2 id="ai-budget-dialog-title">Edit workspace budget</h2><button type="button" aria-label="Close budget editor" disabled={saving} onClick={()=>dialog.current?.close()}><X size={18}/></button></div>
      <p>{monthLabel} · {currency}. Saved to your workspace backend.</p>
      <form onSubmit={async event=>{event.preventDefault();setSaving(true);setError("");try{await onSave({month,currency,amount,warning_percent:warning});dialog.current?.close()}catch(e){setError(e instanceof Error ? e.message : "Could not save budget. Please retry.")}finally{setSaving(false)}}}>
        <label>Monthly budget ({currency})<input autoFocus className="input-field" type="number" min="0.01" max="999999999999.99" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)} disabled={saving}/></label>
        <label>Early warning threshold (%)<input className="input-field" type="number" min="1" max="100" step="1" required value={warning} onChange={e=>setWarning(Number(e.target.value))} disabled={saving}/></label>
        {error&&<div className="ai-message error" role="alert">{error}</div>}
        <div className="ai-actions"><button type="button" className="btn-secondary" disabled={saving} onClick={()=>dialog.current?.close()}>Cancel</button><button className="btn-primary" disabled={saving}>{saving ? "Saving…" : "Save budget"}</button></div>
      </form>
    </dialog>
  </>;
}
