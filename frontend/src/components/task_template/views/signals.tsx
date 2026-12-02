/*
 * Signals (Grok's "lights, flags and tags"): small pre-built emoji labels so anyone sees in a second what
 * an item needs — a traffic light, flags, a stage icon and tags. One picker for every page (Task
 * Management, Audit Template / Google health, the health pages, Product Sync, Onboarding); saved per page
 * scope and item key by backend routes/item_signals.py.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { Plus } from "lucide-react";
import { AnchoredPopover } from "../../ui/AnchoredPopover";
import { request } from "../../../lib/api";

export type Signals = { light: "" | "green" | "yellow" | "red" | "grey"; auto?: boolean; flags: string[]; stage: string; tags: string[] };
export const NO_SIGNALS: Signals = { light: "", flags: [], stage: "", tags: [] };

export const LIGHTS = [
  { key: "green", emoji: "🟢", label: "On track" }, { key: "yellow", emoji: "🟡", label: "At risk" },
  { key: "red", emoji: "🔴", label: "Late / stuck" }, { key: "grey", emoji: "⚪", label: "Not started" },
] as const;
export const FLAGS = ["🔴 Priority", "✋ Needs Yes", "💰 Money", "⛔ Blocked", "👉 Waiting on someone", "🔥 Urgent", "🐞 Bug"];
export const STAGES = ["💡 Idea", "✏️ Drafting", "🎨 In design", "🧪 Testing", "⏳ Waiting Yes", "🚀 Live", "✅ Checked"];
export const TAGS = ["One-time", "🔁 Weekly", "🔁 Monthly", "TDO", "UK", "🧰 Skill"];

const keep = (e: SyntheticEvent) => e.stopPropagation();
const emojiOf = (text: string) => text.split(" ")[0];
const isEmpty = (s?: Signals) => !s || (!s.light && !s.flags.length && !s.stage && !s.tags.length);
const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

/** One page's signals by item key; a change shows at once and is saved (put back if the save fails).
 *  With a null scope it fetches and polls nothing (ready stays false), for a page that is handed a store. */
export function useSignals(scope: string | null) {
  const [items, setItems] = useState<Record<string, Signals>>({});
  const [canEdit, setCanEdit] = useState(false);
  const [ready, setReady] = useState(false);
  const load = useCallback(() => (scope === null ? Promise.resolve() : request<{ can_edit: boolean; items: Record<string, Signals> }>(`/signals/${scope}`)
    .then((r) => { setItems(r.items); setCanEdit(r.can_edit); setReady(true); }).catch(() => undefined)), [scope]);
  useEffect(() => {
    if (scope === null) return undefined;
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [scope, load]);
  const now = useRef(items);
  now.current = items;
  const change = useCallback(async (key: string, next: Signals) => {
    if (scope === null) return null;
    const before = now.current[key];
    setItems((prev) => ({ ...prev, [key]: next }));
    try {
      await request(`/signals/${scope}`, { method: "PUT", body: JSON.stringify({ key, signals: next }) });
      return null;
    } catch (error) {
      setItems((prev) => { const out = { ...prev }; if (before) out[key] = before; else delete out[key]; return out; });
      return error instanceof Error ? error.message : "Couldn't save the signals";
    }
  }, [scope]);
  return { ready, canEdit, get: (key: string) => items[key] ?? NO_SIGNALS, change };
}
export type SignalStore = ReturnType<typeof useSignals>;

/** The signals as the board / sheet row shows them: light · flags · stage · tags. */
export function SignalChips({ value }: { value: Signals }) {
  const light = LIGHTS.find((l) => l.key === value.light);
  return (
    <span className="tm-signals">
      {light && <span title={light.label} aria-label={light.label}>{light.emoji}</span>}
      {value.flags.length > 0 && <span title={value.flags.join(", ")}>{value.flags.map(emojiOf).join("")}</span>}
      {value.stage && <span className="tm-signal-pill" title="Stage">{value.stage}</span>}
      {value.tags.map((tag) => <span key={tag} className="tm-signal-pill muted">{tag}</span>)}
    </span>
  );
}

/** The signals, and (for people who can edit) a click opens the picker: Grok's four groups. */
export function SignalsButton({ name, value, canEdit, onChange }: { name: string; value: Signals; canEdit: boolean; onChange: (next: Signals) => void }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  if (!canEdit) return isEmpty(value) ? null : <SignalChips value={value} />;
  const set = (patch: Partial<Signals>) => onChange({ ...value, ...patch });
  const pill = (on: boolean) => `tm-signal-opt ${on ? "on" : ""}`;
  return (
    <span className="inline-flex" onClick={keep} onPointerDown={keep} onKeyDown={keep}>
      <button ref={anchor} type="button" className={`tm-signal-btn ${isEmpty(value) ? "empty" : ""}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label={`Signals of ${name}`} title="Signals: light, flags, stage and tags" onClick={() => setOpen((v) => !v)}>
        {isEmpty(value) ? <><Plus size={12} aria-hidden />Signals</> : <SignalChips value={value} />}
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={340} onClose={() => setOpen(false)} className="tm-e tm-menu tm-signal-menu">
          <div role="dialog" aria-label={`Signals of ${name}`} className="tm-signal-panel">
            <b>🚦 Traffic light</b>
            <div>{LIGHTS.map((l) => <button key={l.key} type="button" className={pill(value.light === l.key)} aria-pressed={value.light === l.key}
              onClick={() => set({ light: value.light === l.key ? "" : l.key })}>{l.emoji} {l.label}</button>)}</div>
            <b>🚩 Flags (pick any)</b>
            <div>{FLAGS.map((f) => <button key={f} type="button" className={pill(value.flags.includes(f))} aria-pressed={value.flags.includes(f)}
              onClick={() => set({ flags: toggle(value.flags, f) })}>{f}</button>)}</div>
            <b>📍 Stage (where we are)</b>
            <div>{STAGES.map((s) => <button key={s} type="button" className={pill(value.stage === s)} aria-pressed={value.stage === s}
              onClick={() => set({ stage: value.stage === s ? "" : s })}>{s}</button>)}</div>
            <b>🏷️ Tags</b>
            <div>{[...new Set([...TAGS, ...value.tags])].map((t) => <button key={t} type="button" className={pill(value.tags.includes(t))} aria-pressed={value.tags.includes(t)}
              onClick={() => set({ tags: toggle(value.tags, t) })}>{t}</button>)}</div>
            <input data-esc-local value={custom} maxLength={40} placeholder="+ Add your own emoji or tag, then Enter" aria-label="Add your own emoji or tag"
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && custom.trim()) { set({ tags: toggle(value.tags.filter((t) => t !== custom.trim()), custom.trim()) }); setCustom(""); } }} />
            {!isEmpty(value) && <button type="button" className="tm-link" onClick={() => onChange(NO_SIGNALS)}>Clear all</button>}
          </div>
        </AnchoredPopover>
      )}
    </span>
  );
}

/* For views whose rows are memoised (Task Management): the page provides its store once, rows read it. */
type SignalsCtx = { store: ReturnType<typeof useSignals>; report: (error: string | null) => void };
const SignalsContext = createContext<SignalsCtx | null>(null);

export function SignalsProvider({ scope, onError, children }: { scope: string; onError: (error: string) => void; children: ReactNode }) {
  const store = useSignals(scope);
  return <SignalsContext.Provider value={{ store, report: (error) => { if (error) onError(error); } }}>{children}</SignalsContext.Provider>;
}

/** An item's signals from the page's provider; nothing outside one. */
export function ProvidedSignals({ itemKey, name }: { itemKey: string; name: string }) {
  const ctx = useContext(SignalsContext);
  if (!ctx?.store.ready) return null;
  return <SignalsButton name={name} value={ctx.store.get(itemKey)} canEdit={ctx.store.canEdit} onChange={(next) => void ctx.store.change(itemKey, next).then(ctx.report)} />;
}
