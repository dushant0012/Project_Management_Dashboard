import { useEffect, useRef, useState } from "react";
import { Check, CheckCircle2, ChevronDown, Circle, CircleDashed, Clock3, Hammer } from "lucide-react";
import "./productTabApproval.css";
import { request } from "../../lib/api";

type Status = "none" | "not_approved" | "working" | "approved";
type Approval = { status?: Status; approved: boolean; actor_name: string | null; updated_at: string | null; can_approve: boolean; can_mark_working?: boolean };
const labels: Record<string, string> = { all: "All", price: "Price", issues: "Sync", productSync: "Product Sync", imageHealth: "Image Health", customLabel: "Google Custom Labels", productFeedAudit: "Product Feed Audit", connectionSheet: "Connection Sheet", connection: "Connection" };
const STATUS: Record<Status, { label: string; Icon: typeof Check }> = {
  none: { label: "Status", Icon: Circle },
  not_approved: { label: "Not approved", Icon: CircleDashed },
  working: { label: "Working on it", Icon: Hammer },
  approved: { label: "Approved", Icon: CheckCircle2 },
};
const ORDER: Status[] = ["none", "not_approved", "working", "approved"];

const statusOf = (approval: Approval): Status => approval.status ?? (approval.approved ? "approved" : "none");

/** Mount keyed by tab so a pending response can never change a different tab. */
export function ProductTabApproval({ tab, endpoint = `/products/tab-approvals/${encodeURIComponent(tab)}`, label = labels[tab] || tab }: { tab: string; endpoint?: string; label?: string }) {
  const [approval, setApproval] = useState<Approval | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const saving = useRef(false);
  const revision = useRef(0);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (saving.current) return;
      const current = ++revision.current;
      try {
        const value = await request<Approval>(endpoint);
        if (alive && current === revision.current) { setApproval(value); setError(""); }
      } catch { if (alive && current === revision.current) setError("Status could not be loaded"); }
    };
    void load();
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [endpoint]);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    // Dialogs stop bubbling mouse events; capture still sees clicks outside this menu.
    document.addEventListener("mousedown", away, true);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", away, true); document.removeEventListener("keydown", key); };
  }, [open]);

  if (!approval) return error
    ? <span className="pta-pill is-error" role="alert" title={error}>{error}</span>
    : <span className="tdo-skeleton-block pta-skeleton" aria-hidden />;

  const status = statusOf(approval);
  const current = STATUS[status];
  const allowed = (next: Status) => next !== status && (status === "approved" || next === "approved" ? approval.can_approve : approval.can_approve || approval.can_mark_working === true);
  const canChange = ORDER.some(allowed);
  const at = approval.updated_at ? new Date(approval.updated_at) : null;
  const when = at ? `${at.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })} at ${at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : "";
  const detail = at && status !== "none" ? `${current.label} on ${when}` : status === "none" ? "No status set yet" : current.label;
  const choose = async (next: Status) => {
    setOpen(false);
    if (!allowed(next) || busy) return;
    saving.current = true; revision.current += 1;
    setBusy(true); setError("");
    try { setApproval(await request<Approval>(endpoint, { method: "PUT", body: JSON.stringify({ status: next }) })); }
    catch { setError("Couldn't save. Try again."); }
    finally { saving.current = false; setBusy(false); }
  };

  return <div className="pta" ref={wrap} aria-live="polite">
    <button type="button" className={`pta-pill is-${status}`} disabled={!canChange || busy} aria-haspopup="menu" aria-expanded={open}
      aria-label={`${label} tab: ${current.label}`} title={detail} onClick={() => setOpen(value => !value)}>
      {busy ? <Clock3 size={13} aria-hidden /> : <current.Icon size={13} aria-hidden />}
      {busy ? "Saving…" : current.label}
      {canChange && <ChevronDown size={12} aria-hidden />}
    </button>
    {error && <span className="pta-error" role="alert">{error}</span>}
    {open && <div className="pta-menu" role="menu" aria-label="Tab status">
      <div className="pta-menu-head">Manager review · {label}</div>
      {ORDER.map(option => {
        const { label, Icon } = STATUS[option];
        const can = allowed(option);
        return <button key={option} type="button" role="menuitemradio" aria-checked={option === status} disabled={!can && option !== status}
          className={`pta-item is-${option}`} onClick={() => void choose(option)}
          title={!can && option !== status ? "Only a manager can approve or remove an approval" : undefined}>
          <Icon size={14} aria-hidden />{label}{option === status && <Check size={13} className="pta-check" aria-hidden />}
        </button>;
      })}
      {at && status !== "none" && <div className="pta-menu-foot">{detail}</div>}
    </div>}
  </div>;
}
