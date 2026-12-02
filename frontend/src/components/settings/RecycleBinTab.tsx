import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, History, Layers, Search, FileText, Package, RotateCcw, Trash2, Undo2, UserRound, Users, Wrench, X } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import SettingsConfirmDialog from "./SettingsConfirmDialog";
import SettingsSelect from "./SettingsSelect";

// Recorded deletions from integrated features. Only
// supported tool/tab/component payloads can currently be restored.
const PAGE_SIZE = 50;
const UNKNOWN_ACTOR = "__unknown__";

type BinItem = {
  id: number; entity_type: string; entity_id: string; label: string; surface: string | null;
  actor_id: number | null; actor_name: string | null; actor_email: string | null; actor_role: string | null;
  deleted_at: string; restored_at: string | null; restored_by: string | null; restorable: boolean;
};
type Person = { actor_email: string | null; actor_name: string | null; actor_role: string | null; n: number; last_at: string };
type Kind = { entity_type: string; n: number };

const KIND_LABEL: Record<string, string> = {
  tool: "Tool", component: "Component", tab: "Tool tab", reach_out: "Reach out",
  outcome: "Outcome", channel: "Channel", assignee: "Assignee", column: "Column", user: "Account",
  pdp_column: "PDP column", pdp_rows: "PDP rows",
  ecommerce_rows: "Ecommerce rows", ecommerce_column: "Ecommerce column", ecommerce_dashboard: "Ecommerce dashboard",
  stylehub_column: "Pic Bank column", audit_row: "Audit row",
};
const kindLabel = (k: string) => KIND_LABEL[k] || k.replace(/_/g, " ");
// Same rotation as Access Control, so each person keeps a distinct colour.
const PERSON_TONES = ["violet", "blue", "amber", "rose", "emerald", "orange"] as const;
const personKey = (person: Person) => person.actor_email || UNKNOWN_ACTOR;
const personName = (person: Person) => person.actor_name?.trim() || person.actor_email || "Unknown person";

function shortWhen(value: string): string {
  const d = parseWhen(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function parseWhen(value: string): Date {
  const raw = String(value || "").replace(" ", "T");
  return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`);
}

function fullWhen(value: string): string {
  const d = parseWhen(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

function DeletedOn({ value }: { value: string }) {
  const date = parseWhen(value);
  if (Number.isNaN(date.getTime())) return <span>{value || "Not recorded"}</span>;
  return (
    <time dateTime={date.toISOString()} title={fullWhen(value)}>
      <span className="block">{date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>
      <span className="settings-recycle-meta block">{date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
    </time>
  );
}

export default function RecycleBinTab() {
  const [items, setItems] = useState<BinItem[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [actor, setActor] = useState<string>("");
  const [kind, setKind] = useState<string>("");
  // Which part of the history is listed: still deleted, restored, or both.
  const [history, setHistory] = useState<"deleted" | "restored" | "all">("deleted");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<{ ids: number[]; label?: string } | null>(null);
  const [purgeError, setPurgeError] = useState("");
  const mutationPending = useRef(false);
  const loadSequence = useRef(0);
  const mounted = useRef(true);
  const toastTimer = useRef<ReturnType<typeof window.setTimeout> | null>(null);

  const say = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (!mounted.current) return;
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  const load = useCallback(async () => {
    if (!mounted.current) return;
    const sequence = ++loadSequence.current;
    let changingPage = false;
    setLoading(true);
    setError("");
    try {
      const res = await api.recycleBin.list({
        actor: actor && actor !== UNKNOWN_ACTOR ? actor : undefined,
        actor_missing: actor === UNKNOWN_ACTOR,
        entity_type: kind || undefined,
        include_restored: history === "all",
        restored_only: history === "restored",
        search,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      if (!mounted.current || sequence !== loadSequence.current) return;
      if (page > 0 && page * PAGE_SIZE >= res.total) {
        changingPage = true;
        setItems([]);
        setPage(Math.max(0, Math.ceil(res.total / PAGE_SIZE) - 1));
        return;
      }
      setItems(res.items || []);
      setPeople(res.people || []);
      setKinds(res.kinds || []);
      setTotal(res.total);
    } catch (e: any) {
      if (!mounted.current || sequence !== loadSequence.current) return;
      setError(e?.message || "Could not open the recycle bin.");
    } finally {
      if (mounted.current && sequence === loadSequence.current && !changingPage) setLoading(false);
    }
  }, [actor, kind, history, search, page]);
  // A mutation finishing after a filter change must refresh the current view.
  const latestLoad = useRef(load);
  latestLoad.current = load;

  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(() => void load(), search.trim() ? 250 : 0);
    return () => { window.clearTimeout(timer); loadSequence.current += 1; };
  }, [load, search]);

  const visible = items;

  const act = async (id: number) => {
    if (mutationPending.current || loading || error) return;
    mutationPending.current = true;
    setBusy(id);
    try {
      const res = await api.recycleBin.restore(id);
      if (!mounted.current) return;
      if (res.put_back === false) throw new Error("This record could not be restored. Its saved data has been kept.");
      say(`${res.label} restored to its dashboard`);
      await latestLoad.current();
    } catch (cause) {
      say(cause instanceof Error ? cause.message : "The record could not be restored.", "bad");
      if (cause instanceof ApiError && (cause.status === 404 || cause.status === 409)) await latestLoad.current();
    } finally {
      mutationPending.current = false;
      if (mounted.current) setBusy(null);
    }
  };

  const purge = async () => {
    if (!purgeTarget?.ids.length || mutationPending.current || loading || error) return;
    mutationPending.current = true;
    setBusy(-1);
    setPurgeError("");
    try {
      const ids = purgeTarget.ids;
      let removed = ids.length;
      if (ids.length === 1) await api.recycleBin.purge(ids[0]);
      else removed = (await api.recycleBin.empty(ids)).removed;
      if (!mounted.current) return;
      say(`${removed} deletion record${removed === 1 ? "" : "s"} permanently removed`);
      setPurgeTarget(null);
      await latestLoad.current();
    } catch (cause) {
      if (!mounted.current) return;
      const message = cause instanceof Error ? cause.message : "Could not delete these records. Please try again.";
      if (cause instanceof ApiError && (cause.status === 404 || cause.status === 409)) {
        setPurgeTarget(null);
        say(message, "bad");
        await latestLoad.current();
      } else setPurgeError(message);
    } finally {
      mutationPending.current = false;
      if (mounted.current) setBusy(null);
    }
  };

  const requestPurge = (ids: number[], label?: string) => {
    if (!ids.length || mutationPending.current || loading || error) return;
    setPurgeError("");
    setPurgeTarget({ ids: [...ids], label });
  };

  const closePurge = () => {
    if (mutationPending.current) return;
    setPurgeTarget(null);
    setPurgeError("");
  };

  const clearFilters = () => {
    setActor("");
    setKind("");
    setSearch("");
    setHistory("deleted");
    setPage(0);
  };

  const totalHeld = people.reduce((n, p) => n + p.n, 0);

  const filtersActive = Boolean(actor || kind || search || history !== "deleted");

  const pickActor = (value: string) => { setActor(value); setPage(0); };
  // Same colour for a person / type everywhere: panel, dropdown and table rows.
  const personTone = (email: string | null) => {
    const index = people.findIndex(person => personKey(person) === (email?.trim().toLowerCase() || UNKNOWN_ACTOR));
    return PERSON_TONES[(index < 0 ? 0 : index) % PERSON_TONES.length];
  };
  const kindTone = (type: string) => {
    const index = kinds.findIndex(item => item.entity_type === type);
    return PERSON_TONES[((index < 0 ? 0 : index) + 2) % PERSON_TONES.length];
  };
  const lastActivity = people.reduce<string>((latest, person) => (!latest || parseWhen(person.last_at) > parseWhen(latest) ? person.last_at : latest), "");

  return (
    <section aria-label="Recycle bin" className="settings-surface settings-recycle">
      <aside className="settings-recycle-people" aria-label="Deleted items by person">
        <div className="settings-recycle-people-head">
          <span className="settings-heading" data-tone="violet"><Users size={13} /> People</span>
          <span className="text-xs text-dark-text3">{people.length} {people.length === 1 ? "person" : "people"}</span>
        </div>
        {/* Everyone is the summary header; individual people are listed beneath it. */}
        <button type="button" aria-pressed={actor === ""} onClick={() => pickActor("")} className="settings-recycle-everyone">
          <span className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-dark-text"><Users size={14} /> Everyone</span>
            <span className="settings-recycle-everyone-total">{totalHeld}</span>
          </span>
          <span className="mt-2 grid grid-cols-2 gap-2 text-left">
            <span><span className="block text-[11px] text-dark-text3">People</span><span className="block text-[13px] font-semibold tabular-nums text-dark-text">{people.length}</span></span>
            <span><span className="block text-[11px] text-dark-text3">Last deletion</span><span className="block text-[13px] font-semibold text-dark-text">{lastActivity ? shortWhen(lastActivity) : "—"}</span></span>
          </span>
        </button>
        <span className="settings-recycle-subhead">By person</span>
        <div className="settings-recycle-people-list" role="list">
          {people.map((person, index) => {
            const key = personKey(person);
            const share = totalHeld ? Math.round((person.n / totalHeld) * 100) : 0;
            return (
              <button key={key} type="button" role="listitem" aria-pressed={actor === key} onClick={() => pickActor(actor === key ? "" : key)} className="settings-recycle-person-card" title={person.actor_email || undefined}>
                <span className="settings-avatar h-8 w-8 text-xs" data-tone={PERSON_TONES[index % PERSON_TONES.length]}>{personName(person)[0]?.toUpperCase()}</span>
                <span className="min-w-0 flex-1 text-left">
                  <span className="block truncate text-[13px] font-semibold text-dark-text">{personName(person)}</span>
                  <span className="block truncate text-xs text-dark-text3">{person.actor_role ? `${person.actor_role} · ` : ""}Last {shortWhen(person.last_at)}</span>
                  <span className="settings-recycle-share" aria-hidden="true"><span data-tone={PERSON_TONES[index % PERSON_TONES.length]} style={{ width: `${Math.max(share, 4)}%` }} /></span>
                </span>
                <span className="settings-recycle-count">{person.n}</span>
              </button>
            );
          })}
        </div>
        {kinds.length > 0 && (
          <div className="settings-recycle-kinds">
            <div className="settings-recycle-people-head">
              <span className="settings-heading" data-tone="amber"><Layers size={13} /> By type</span>
              <span className="text-xs text-dark-text3">{kinds.length} {kinds.length === 1 ? "type" : "types"}</span>
            </div>
            <div className="mt-2 flex flex-col gap-0.5" role="list">
              {kinds.map((item, index) => {
                const tone = PERSON_TONES[(index + 2) % PERSON_TONES.length];
                const share = totalHeld ? Math.round((item.n / totalHeld) * 100) : 0;
                return (
                  <button key={item.entity_type} type="button" role="listitem" aria-pressed={kind === item.entity_type} onClick={() => { setKind(kind === item.entity_type ? "" : item.entity_type); setPage(0); }} className="settings-recycle-type-row">
                    <span className="settings-select-dot" data-tone={tone} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-left text-[13px] text-dark-text">{kindLabel(item.entity_type)}</span>
                    <span className="settings-recycle-type-bar" aria-hidden="true"><span data-tone={tone} style={{ width: `${Math.max(share, 6)}%` }} /></span>
                    <span className="w-7 text-right text-xs font-semibold tabular-nums text-dark-text2">{item.n}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </aside>

      <div className="settings-recycle-main">
      <div className="settings-toolbar">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="settings-heading" data-tone="violet"><Trash2 size={13} /> {actor ? `Deleted by ${actor === UNKNOWN_ACTOR ? "unknown person" : personName(people.find(person => personKey(person) === actor) ?? { actor_email: actor, actor_name: null, actor_role: null, n: 0, last_at: "" })}` : "All deleted items"} <span className="border-l border-current/20 pl-2 tabular-nums">{total}</span></h2>
        </div>
        <div className="settings-recycle-filters">
        <div className="settings-search-fold" data-filled={search ? "true" : undefined}>
          <label htmlFor="settings-recycle-search" className="settings-search-fold-icon" title="Search deleted items"><Search size={14} /></label>
          <input id="settings-recycle-search" value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} onKeyDown={event => { if (event.key === "Escape") { setSearch(""); setPage(0); } }} placeholder="Search deleted items…" aria-label="Search recorded deletions" maxLength={200} />
          {search && <button type="button" onClick={() => { setSearch(""); setPage(0); }} aria-label="Clear search"><X size={13} /></button>}
        </div>
        <SettingsSelect
          label="Filter by type"
          icon={Layers}
          value={kind}
          onChange={value => { setKind(value); setPage(0); }}
          options={[
            { value: "", label: "All types", count: totalHeld },
            ...(kind && !kinds.some(item => item.entity_type === kind) ? [{ value: kind, label: kindLabel(kind), tone: "neutral" }] : []),
            ...kinds.map((item, index) => ({ value: item.entity_type, label: kindLabel(item.entity_type), count: item.n, tone: PERSON_TONES[(index + 2) % PERSON_TONES.length] })),
          ]}
        />
        <SettingsSelect
          label="Filter by history"
          icon={History}
          value={history}
          onChange={value => { setHistory(value as typeof history); setPage(0); }}
          options={[
            { value: "deleted", label: "Deleted", tone: "rose" },
            { value: "restored", label: "Restored", tone: "emerald" },
            { value: "all", label: "Deleted & restored", tone: "blue" },
          ]}
        />
        {filtersActive && <button type="button" onClick={clearFilters} className="settings-filter-pill" data-clear="true"><X size={13} /> Clear</button>}
          <button type="button" disabled={visible.length === 0 || busy !== null || loading || !!error} onClick={() => requestPurge(visible.map(item => item.id))} className="settings-quiet-danger" title={`Permanently delete the ${visible.length} item${visible.length === 1 ? "" : "s"} listed below. This cannot be undone.`}>
            <Trash2 size={14} /> Delete all
          </button>
          <button type="button" onClick={() => void load()} disabled={loading || busy !== null} aria-label="Refresh" title="Refresh" className="settings-icon-tool" aria-busy={loading}>
            <RotateCcw size={14} />
          {loading && <span className="sr-only">Working…</span>}</button>
        </div>
      </div>


      {error && <div role="alert" className="settings-tone-warm flex items-start gap-2 rounded-md border px-3 py-2 text-[13px]"><AlertTriangle size={16} className="mt-px shrink-0" />{error}</div>}

      <div aria-busy={loading} aria-label="Deletion records" className="settings-card settings-recycle-list min-h-0 min-w-0 flex-1 overflow-auto">
        {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Recycle Bin" kind="table" labels={["Item", "Deleted by", "Deleted on", "Status", "Actions"]} rows={4} />}>{loading ? null : error ? (
          <div className="px-4 py-12 text-center text-[13px] text-dark-text2">Records could not be loaded. Use Refresh to try again.</div>
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-14 text-center">
            <Trash2 size={24} className="text-dark-text3" />
            <p className="text-sm font-semibold text-dark-text">{filtersActive ? "No matching items" : "No deleted items"}</p>
            {filtersActive && <button type="button" onClick={clearFilters} className="settings-secondary">Clear filters</button>}
          </div>
        ) : (
          <ColorableTable id="RecycleBinTab-1"><table role="table" className="settings-recycle-table" aria-label="Deletion history">
            <thead>
              <tr>
                <th scope="col"><span className="settings-heading" data-tone="violet">Item</span></th>
                <th scope="col"><span className="settings-heading" data-tone="blue">Deleted by</span></th>
                <th scope="col"><span className="settings-heading" data-tone="amber">Deleted on</span></th>
                <th scope="col"><span className="settings-heading" data-tone="rose">Status</span></th>
                <th scope="col"><span className="settings-heading" data-tone="emerald">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {visible.map(item => {
                const Icon = item.entity_type === "user" ? UserRound : item.entity_type === "tool" ? Wrench : item.entity_type === "component" ? Package : FileText;
                const type = kindLabel(item.entity_type);
                const context = item.surface && item.surface.toLowerCase() !== type.toLowerCase() ? `${type} · ${item.surface}` : type;
                const person = item.actor_name?.trim() || item.actor_email || "Unknown person";
                const status = item.restored_at ? "Restored" : item.restorable ? "Can restore" : "Cannot restore";
                return (
                  <tr key={item.id}>
                    <td className="settings-recycle-item">
                      <div className="mx-auto flex w-full min-w-0 max-w-[360px] items-center gap-2.5">
                        <span className="settings-recycle-symbol" data-tone={kindTone(item.entity_type)} aria-hidden="true"><Icon size={14} /></span>
                        <div className="min-w-0 text-left">
                          <div className="settings-recycle-name" title={item.label}>{item.label}</div>
                          <div className="settings-recycle-meta truncate" title={context}>{context}</div>
                        </div>
                      </div>
                    </td>
                    <td className="settings-recycle-person"><span className="settings-recycle-mobile-label" aria-hidden="true">Deleted by</span><span className="settings-recycle-actor" title={item.actor_email || person}><span className="settings-avatar h-6 w-6 text-[11px]" data-tone={personTone(item.actor_email)}>{person[0]?.toUpperCase()}</span><span className="truncate">{person}</span></span></td>
                    <td className="settings-recycle-date"><span className="settings-recycle-mobile-label" aria-hidden="true">Deleted on</span><DeletedOn value={item.deleted_at} /></td>
                    <td className="settings-recycle-status"><span className="settings-recycle-mobile-label" aria-hidden="true">Status</span><span className="settings-heading settings-recycle-state" data-tone={item.restored_at ? "blue" : item.restorable ? "emerald" : "amber"} title={item.restored_at ? `Restored ${fullWhen(item.restored_at)}` : undefined}>{item.restored_at && <Check size={14} />}{status}</span></td>
                    <td className="settings-recycle-actions">
                      {/* Fixed slots keep every trash button in one straight column. */}
                      <div className="settings-recycle-slots">
                        {!item.restored_at && item.restorable ? <button type="button" disabled={busy !== null || loading || !!error} onClick={() => void act(item.id)} className="settings-secondary" data-tone="emerald" aria-busy={busy === item.id}>{<Undo2 size={14} />} {busy === item.id ? "Restoring…" : "Restore"} </button> : <span aria-hidden="true" />}
                        <button type="button" disabled={busy !== null || loading || !!error} onClick={() => requestPurge([item.id], item.label)} title="Permanently delete this record" aria-label={`Permanently delete ${item.label}`} className="settings-quiet-danger settings-icon-button"><Trash2 size={14} /></button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></ColorableTable>
        )}</PageLoadingBoundary>}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs text-dark-text2">
        <span role="status">{loading ? "Loading records…" : error ? "Records unavailable" : `${total ? page * PAGE_SIZE + 1 : 0}–${Math.min((page + 1) * PAGE_SIZE, total)} of ${total} ${filtersActive ? "matching " : ""}records`}</span>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={loading || busy !== null || page === 0} onClick={() => setPage(value => value - 1)} className="settings-secondary">Previous</button>
          <span>Page {page + 1} of {Math.max(1, Math.ceil(total / PAGE_SIZE))}</span>
          <button type="button" disabled={loading || busy !== null || !!error || (page + 1) * PAGE_SIZE >= total} onClick={() => setPage(value => value + 1)} className="settings-secondary">Next</button>
        </div>
      </div>
      </div>

      {purgeTarget && (
        <SettingsConfirmDialog
          title={purgeTarget.ids.length === 1 ? "Delete this record?" : "Delete these records?"}
          description="Permanently remove these deletion records and their saved restore data. Existing dashboard items are not affected. This cannot be undone."
          confirmLabel={purgeTarget.ids.length === 1 ? "Delete record" : `Delete ${purgeTarget.ids.length} records`}
          busy={busy !== null}
          error={purgeError}
          onClose={closePurge}
          onConfirm={() => void purge()}
        >
          <div className="break-words rounded-md border border-dark-border bg-dark-bg3/50 px-3 py-3 text-[13px] text-dark-text">
            {purgeTarget.label || `${purgeTarget.ids.length} displayed record${purgeTarget.ids.length === 1 ? "" : "s"}`}
          </div>
        </SettingsConfirmDialog>
      )}

      {toast && <div role={toast.tone === "bad" ? "alert" : "status"} data-tone={toast.tone === "ok" ? "accent" : "danger"} className="settings-chip pointer-events-none fixed bottom-6 left-1/2 z-[120] max-w-[calc(100vw-2rem)] -translate-x-1/2 px-3 py-2 text-xs shadow-lg">{toast.text}</div>}
    </section>
  );
}
