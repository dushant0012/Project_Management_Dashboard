/**
 * Pick Desk · Section board. Frank's design (pick-desk.html, concept A only)
 * wired as pick-wiring.html describes, on the Pick Desk API the developer
 * built (/api/pick-desk: versions + 409, rack memory, imports, pick sheet).
 * Replaces the Pick List and Pickups tabs of the Orders sheet.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import {
  fileToBase64,
  PickDeskError,
  pickDeskApi,
  type ImportPreview,
  type LineEvent,
  type LinePreview,
  type PickLine,
  type Section,
  type Sheet,
  type Summary,
} from "../../lib/pickDeskApi";
import "./pickDesk.css";
import { useGetLookQuery, useGetPageQuery } from "../api/v2Api";
import { canSeeTab, readMe, useAddedColumns } from "../ui/addedColumns";
import { PageCustomize, WorkDoneDialog } from "../ui/PageTools";
import { useV2Access } from "../access/useV2Access";
import type { TreeRow } from "../types";

const SECTIONS: { id: Section; label: string; hint: string }[] = [
  { id: "warehouse", label: "Warehouse", hint: "House styles on racks" },
  { id: "sale", label: "Sale / Numeros", hint: "#STYLE#NUMBER items" },
  { id: "wholesale", label: "Wholesale", hint: "Wholesale, FGO, Faire" },
  { id: "pickup", label: "Vendor pickups", hint: "Bought from vendor" },
];
const SEC = Object.fromEntries(SECTIONS.map((s) => [s.id, s])) as Record<Section, (typeof SECTIONS)[number]>;
const PICK_ST: Record<string, string> = { open: "To pick", picked: "Picked", oos: "OOS", hold: "Hold" };
const VEND_ST: Record<string, string> = { open: "Call vendor", conf: "Confirmed", done: "Picked up", oos: "Vendor OOS", hold: "Hold" };
const CHANNELS = ["SHOPIFY", "WHOLESALE", "FGO", "FAIRE"];
const stOpts = (l: PickLine) => (l.section === "pickup" ? VEND_ST : PICK_ST);
const isDone = (l: PickLine) => l.status === "picked" || l.status === "done";
const isExc = (o: string) => /--?EXC$/i.test(o || "");
const rackNum = (r: string) => {
  const n = parseInt(r, 10);
  return Number.isNaN(n) ? Infinity : n;
};
const byRack = (a: PickLine, b: PickLine) => rackNum(a.rack) - rackNum(b.rack) || a.sku.localeCompare(b.sku);
const vendorOf = (l: PickLine) => l.vendor_code || (l.style.match(/^[A-Z]+/i)?.[0] ?? "Other").toUpperCase();
const byVendor = (a: PickLine, b: PickLine) => vendorOf(a).localeCompare(vendorOf(b)) || a.sku.localeCompare(b.sku);

const Ico = {
  print: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2M6 14h12v7H6z" /></svg>,
  plus: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M5 12h14" /></svg>,
  trash: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>,
  search: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>,
  close: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18" /></svg>,
};

function Sku({ line }: { line: PickLine }) {
  const i = line.style ? line.sku.indexOf(line.style) : -1;
  if (i < 0) return <span className="sku"><b>{line.sku}</b></span>;
  return (
    <span className="sku">
      <span>{line.sku.slice(0, i)}</span>
      <b>{line.style}</b>
      <span>{line.sku.slice(i + line.style.length)}</span>
    </span>
  );
}

type Toast = { text: string; undo?: () => void; key: number };
type UndoStep = { id: string; changes: Partial<PickLine> };

export function PickDeskBoard() {
  // Shared v2 tools: the team's own columns, who sees which section, work done.
  const { data: look = {} } = useGetLookQuery("pick-desk");
  const { data: metaPage } = useGetPageQuery({ page: "pick-desk" });
  const added = useAddedColumns("pick-desk", look, true);
  const [tool, setTool] = useState<"" | "customize" | "work">("");
  const me = useMemo(readMe, []);
  const lockedSecs = useV2Access().hiddenTabs("pick-desk");
  const allowed = useMemo(() => new Set(SECTIONS.filter((s) => canSeeTab(look, s.id, me, lockedSecs)).map((s) => s.id)), [look, me, lockedSecs]);
  const metaById = useMemo(() => Object.fromEntries((metaPage?.rows ?? []).map((r) => [r.id, r.meta])), [metaPage]);
  const asRow = (l: PickLine) => ({ id: String(l.id), parent_id: null, group: null, title: l.sku, subtitle: "", fields: {}, meta: metaById[String(l.id)] }) as unknown as TreeRow;
  const span = 9 + added.length;
  const [params, setParams] = useSearchParams();
  const sec = (params.get("sec") ?? "all") as Section | "all";
  const ch = params.get("ch") ?? "all";
  const st = params.get("st") ?? "open";
  const [q, setQ] = useState(params.get("q") ?? "");
  const setParam = useCallback(
    (k: string, v: string, def: string) =>
      setParams((p) => {
        const n = new URLSearchParams(p);
        if (v === def) n.delete(k);
        else n.set(k, v);
        return n;
      }, { replace: true }),
    [setParams],
  );

  const [lines, setLines] = useState<PickLine[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [fresh, setFresh] = useState<string[]>([]);
  const [toast, setToast] = useState<Toast | null>(null);
  const [dialog, setDialog] = useState<"" | "import" | "print">("");
  const [printFor, setPrintFor] = useState<{ section?: Section | "all"; order?: string }>({});
  const [orderRef, setOrderRef] = useState<string | null>(null);
  const undoStack = useRef<UndoStep[]>([]);
  const focused = useRef<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const notify = useCallback((text: string, undo?: () => void) => setToast({ text, undo, key: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.undo ? 6000 : 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Load, then poll every 20 s (paused while the tab is hidden). Never move a row someone is typing in.
  const load = useCallback(async (first = false) => {
    try {
      const [{ lines: all }, s] = await Promise.all([pickDeskApi.listAll("all"), pickDeskApi.summary()]);
      setSummary(s.sections);
      setLines((prev) => {
        if (first || !focused.current) return all;
        const keep = prev.find((l) => l.id === focused.current);
        return keep ? all.map((l) => (l.id === keep.id ? keep : l)) : all;
      });
      setLoadError("");
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Couldn't load the board.");
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => {
    void load(true);
    const t = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 20000);
    return () => window.clearInterval(t);
  }, [load]);
  const refreshSummary = useCallback(() => void pickDeskApi.summary().then((s) => setSummary(s.sections)).catch(() => undefined), []);

  const replace = (line: PickLine) => setLines((ls) => ls.map((l) => (l.id === line.id ? line : l)));

  /** One change to one line, with the version check. 409 shows the server's line and keeps what was typed. */
  const patch = useCallback(
    async (line: PickLine, changes: Partial<Pick<PickLine, "status" | "notes" | "rack" | "qty" | "section">>, opts: { undoable?: boolean } = {}) => {
      setSaving((s) => new Set(s).add(line.id));
      setRefused((r) => {
        const { [line.id]: _, ...rest } = r;
        return rest;
      });
      try {
        const res = await pickDeskApi.patch(line.id, line.version, changes);
        replace(res.line);
        if (opts.undoable !== false) undoStack.current.push({ id: line.id, changes: Object.fromEntries(Object.keys(changes).map((k) => [k, line[k as keyof PickLine]])) as Partial<PickLine> });
        if (changes.rack) {
          if (res.filled_count) {
            notify(`Rack ${changes.rack} saved for style ${line.style} · filled ${res.filled_count} more line${res.filled_count === 1 ? "" : "s"}`);
            void load();
          } else notify(`Rack ${changes.rack} saved for style ${line.style}`);
        }
        refreshSummary();
        return res.line;
      } catch (e) {
        if (e instanceof PickDeskError && e.status === 409 && e.current) {
          replace(e.current);
          setRefused((r) => ({ ...r, [line.id]: "Someone else changed this line. Their version is shown; your text is still here." }));
        } else notify(e instanceof Error ? e.message : "Couldn't save.");
        return null;
      } finally {
        setSaving((s) => {
          const n = new Set(s);
          n.delete(line.id);
          return n;
        });
      }
    },
    [notify, load, refreshSummary],
  );

  const undo = useCallback(async () => {
    const step = undoStack.current.pop();
    if (!step) return notify("Nothing to undo");
    const line = lines.find((l) => l.id === step.id);
    if (!line) return notify("That line is gone");
    if (await patch(line, step.changes as Partial<Pick<PickLine, "status" | "notes" | "rack">>, { undoable: false })) notify("Undone");
  }, [lines, patch, notify]);

  const remove = async (line: PickLine) => {
    try {
      await pickDeskApi.archive(line.id, line.version);
      setLines((ls) => ls.filter((l) => l.id !== line.id));
      setSel((s) => s.filter((x) => x !== line.id));
      refreshSummary();
      notify(`Removed ${line.sku}`, async () => {
        const { line: back } = await pickDeskApi.restore(line.id);
        setLines((ls) => [...ls, back]);
        refreshSummary();
        setToast(null);
      });
    } catch (e) {
      notify(e instanceof Error ? e.message : "Couldn't remove.");
    }
  };

  const bulk = async (action: "picked" | "oos" | "move" | "archive", section?: Section) => {
    const items = lines.filter((l) => sel.includes(l.id)).map((l) => ({ id: l.id, version: l.version }));
    if (!items.length) return;
    try {
      const res = await pickDeskApi.bulk(items, action, section);
      if (action === "archive") setLines((ls) => ls.filter((l) => !sel.includes(l.id)));
      else setLines((ls) => ls.map((l) => res.lines.find((x) => x.id === l.id) ?? l));
      notify(`${res.count} line${res.count === 1 ? "" : "s"} ${action === "picked" ? "marked picked" : action === "oos" ? "marked OOS" : action === "move" ? `moved to ${SEC[section!].label}` : "removed"}`);
      setSel([]);
      refreshSummary();
    } catch (e) {
      if (e instanceof PickDeskError && e.status === 409) {
        notify(`Nothing changed: ${e.staleIds.length || "some"} line${e.staleIds.length === 1 ? " was" : "s were"} changed by someone else. Reloaded.`);
        void load();
      } else notify(e instanceof Error ? e.message : "Couldn't apply.");
    }
  };

  // Keyboard: / search · N add · Esc close · Ctrl+Z undo (never while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");
      if (e.key === "Escape") {
        setOrderRef(null);
        return;
      }
      if (typing || e.metaKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if ((e.key === "n" || e.key === "N") && !e.ctrlKey) {
        e.preventDefault();
        setDialog("import");
      } else if ((e.key === "z" || e.key === "Z") && e.ctrlKey) {
        e.preventDefault();
        void undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo]);

  // Search waits 150 ms, then goes into the URL.
  useEffect(() => {
    const t = window.setTimeout(() => setParam("q", q, ""), 150);
    return () => window.clearTimeout(t);
  }, [q, setParam]);

  // Rows that finish stay in place (greyed) until the next load hides them.
  const [stickyDone, setStickyDone] = useState<Set<string>>(new Set());
  useEffect(() => setStickyDone(new Set()), [st, sec, ch]);
  const filtered = useMemo(() => {
    const ql = (params.get("q") ?? "").toLowerCase().trim();
    return lines.filter(
      (l) =>
        (ch === "all" || l.channel === ch) &&
        (st === "all" || (st === "open" ? !isDone(l) || stickyDone.has(l.id) : l.status === st)) &&
        (!ql || [l.sku, l.order_ref, l.notes, l.rack, l.channel].join(" ").toLowerCase().includes(ql)),
    );
  }, [lines, ch, st, params, stickyDone]);

  const today = new Date().toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
  const secs = (sec === "all" ? SECTIONS : [SEC[sec]]).filter((s) => allowed.has(s.id));
  const shownLines = filtered.filter((l) => (sec === "all" || l.section === sec) && allowed.has(l.section));
  const allSel = shownLines.length > 0 && shownLines.every((l) => sel.includes(l.id));
  const channels = [...new Set([...CHANNELS, ...lines.map((l) => l.channel)])];

  const statusChange = (l: PickLine, v: string) => {
    if ((v === "picked" || v === "done") && st === "open") setStickyDone((s) => new Set(s).add(l.id));
    void patch(l, { status: v as PickLine["status"] });
  };

  return (
    <div className="pdx">
      <header className="bar">
        <div className="wrap">
          <div className="brand">
            <div className="mark">P</div>
            <div>
              <h1>Pick Desk</h1>
              <small>Replaces the Pick List + Pickups tabs</small>
            </div>
          </div>
          <div className="spacer" />
          <span className="datechip">{today}</span>
          <button className="btn" type="button" onClick={() => setTool("work")} title="What people reported doing">Work done</button>
          <button className="btn" type="button" onClick={() => setTool("customize")} title="Add columns, choose who sees each section">Customize</button>
          <button className="btn" type="button" onClick={() => { setPrintFor({ section: sec }); setDialog("print"); }}>
            {Ico.print}Pick sheet
          </button>
          <button className="btn primary" type="button" onClick={() => setDialog("import")} title="Add / Import (N)">
            {Ico.plus}Add / Import
          </button>
        </div>
      </header>

      <main className="wrap">
        <div className="tiles">
          {SECTIONS.filter((s) => allowed.has(s.id)).map((s) => {
            const sm = summary?.[s.id] ?? { open: 0, total: 0, finished: 0, oos: 0, confirmed: 0, exchange: 0, closeout: 0 };
            return (
              <button key={s.id} type="button" className={`tile s-${s.id}`} aria-pressed={sec === s.id} onClick={() => setParam("sec", sec === s.id ? "all" : s.id, "all")}>
                <span className="lbl">
                  {s.label}
                  <span>{s.hint}</span>
                </span>
                <span className="num">
                  {sm.open}
                  <small>
                    {s.id === "pickup" ? "to collect" : "to pick"} · {sm.total} lines
                  </small>
                </span>
                <span className="meter">
                  <i style={{ width: `${sm.total ? (sm.finished / sm.total) * 100 : 0}%` }} />
                  <i className="bad" style={{ width: `${sm.total ? (sm.oos / sm.total) * 100 : 0}%` }} />
                </span>
                <span className="flags">
                  {sm.oos > 0 && <span className="chip bad">{sm.oos} OOS</span>}
                  {sm.confirmed > 0 && <span className="chip" style={{ background: "var(--vp-soft)", color: "var(--vp)" }}>{sm.confirmed} confirmed</span>}
                  {sm.exchange > 0 && <span className="chip exc">{sm.exchange} exchange</span>}
                  {sm.closeout > 0 && <span className="chip co">{sm.closeout} closeout</span>}
                </span>
              </button>
            );
          })}
        </div>

        <section>
          <div className="toolbar">
            <div className="search">
              {Ico.search}
              <input ref={searchRef} type="search" placeholder="Search SKU, order, rack, note" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <select className="sel" aria-label="Channel" value={ch} onChange={(e) => setParam("ch", e.target.value, "all")}>
              <option value="all">All channels</option>
              {channels.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <select className="sel" aria-label="Status" value={st} onChange={(e) => setParam("st", e.target.value, "open")}>
              <option value="open">Not finished</option>
              <option value="all">All lines</option>
              <option value="oos">OOS only</option>
              <option value="conf">Vendor confirmed</option>
              <option value="hold">On hold</option>
            </select>
            <div className="spacer" />
            {sel.length > 0 && (
              <div className="bulk">
                {sel.length} selected
                <button className="btn sm" type="button" onClick={() => void bulk("picked")}>Mark picked</button>
                <button className="btn sm" type="button" onClick={() => void bulk("oos")}>Mark OOS</button>
                <select className="sel" aria-label="Move selected" value="" onChange={(e) => e.target.value && void bulk("move", e.target.value as Section)}>
                  <option value="">Move to…</option>
                  {SECTIONS.map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </select>
                <button className="btn sm" type="button" onClick={() => void bulk("archive")}>Remove</button>
                <button className="btn sm ghost" type="button" onClick={() => setSel([])}>Clear</button>
              </div>
            )}
          </div>

          <div className="tabs">
            {[{ id: "all" as const, label: "All sections" }, ...SECTIONS].map((s) => {
              const c = filtered.filter((l) => s.id === "all" || l.section === s.id).length;
              return (
                <button key={s.id} type="button" className={`tab ${s.id !== "all" ? `s-${s.id}` : ""}`} aria-pressed={sec === s.id} onClick={() => setParam("sec", s.id, "all")}>
                  {s.id !== "all" && <span className="dot" />}
                  {s.label}
                  <span className="c">{c}</span>
                </button>
              );
            })}
          </div>

          <div className="panel">
            <div className="scroll">
              <table className="grid">
                <thead>
                  <tr>
                    <th style={{ width: 34 }}>
                      <input type="checkbox" aria-label="Select all shown" checked={allSel} onChange={(e) => setSel(e.target.checked ? shownLines.map((l) => l.id) : [])} />
                    </th>
                    <th style={{ width: 80 }}>Rack</th>
                    <th>SKU</th>
                    <th style={{ width: 50 }}>Qty</th>
                    <th style={{ width: 110 }}>Channel</th>
                    <th style={{ width: 170 }}>Order #</th>
                    <th style={{ width: 140 }}>Status</th>
                    <th>Notes / OOS / Conf.</th>
                    {added.map((c) => <th key={c.id} style={{ width: 120 }}>{c.header}</th>)}
                    <th style={{ width: 40 }} />
                  </tr>
                </thead>
                <tbody>
                  {!loaded && (
                    <tr><td colSpan={span}><div className="empty">Loading…</div></td></tr>
                  )}
                  {loaded && loadError && (
                    <tr><td colSpan={span}><div className="empty">{loadError}</div></td></tr>
                  )}
                  {loaded && !loadError && shownLines.length === 0 && (
                    <tr><td colSpan={span}><div className="empty">No lines match. Change the filters or add lines with Add / Import.</div></td></tr>
                  )}
                  {secs.map((s) => {
                    const its = filtered.filter((l) => l.section === s.id).sort(s.id === "pickup" ? byVendor : byRack);
                    if (!its.length) return null;
                    const all = lines.filter((l) => l.section === s.id);
                    const left = all.filter((l) => !isDone(l)).length;
                    return [
                      <tr key={`g-${s.id}`} className={`grp s-${s.id}`}>
                        <td colSpan={span}>
                          <div className="grp-in">
                            <strong>{s.label}</strong>
                            <span>
                              {left} of {all.length} {s.id === "pickup" ? "still to collect · sorted by vendor" : "still to pick · sorted by rack"}
                            </span>
                            <button className="btn sm" type="button" onClick={() => { setPrintFor({ section: s.id }); setDialog("print"); }}>Pick sheet</button>
                          </div>
                        </td>
                      </tr>,
                      ...its.map((l) => (
                        <Row
                          key={l.id}
                          line={l}
                          selected={sel.includes(l.id)}
                          saving={saving.has(l.id)}
                          refused={refused[l.id]}
                          fresh={fresh.includes(l.id)}
                          onSelect={(on) => setSel((x) => (on ? [...x, l.id] : x.filter((y) => y !== l.id)))}
                          onStatus={(v) => statusChange(l, v)}
                          onNotes={(v) => void patch(l, { notes: v })}
                          onRack={(v) => void patch(l, { rack: v })}
                          onRemove={() => void remove(l)}
                          onOrder={() => setOrderRef(l.order_ref)}
                          onFocus={(on) => (focused.current = on ? l.id : null)}
                          extra={added.map((c) => <td key={c.id}>{c.render(asRow(l))}</td>)}
                        />
                      )),
                    ];
                  })}
                </tbody>
              </table>
            </div>
            <div className="foot">
              <span>
                {shownLines.length} line{shownLines.length === 1 ? "" : "s"} shown · racks fill in automatically from earlier picks of the same style
              </span>
              <span>Sorted by rack, then SKU</span>
            </div>
          </div>
        </section>
      </main>

      {dialog === "import" && (
        <ImportDialog
          onClose={() => setDialog("")}
          onAdded={(ids, text) => {
            setFresh(ids);
            window.setTimeout(() => setFresh([]), 2400);
            notify(text);
            void load();
          }}
        />
      )}
      {dialog === "print" && <PrintDialog initial={printFor} onClose={() => setDialog("")} />}
      {tool === "customize" && <PageCustomize page="pick-desk" title="Pick Desk" description="Replaces the Pick List + Pickups tabs" sections={SECTIONS.map((s) => ({ key: s.id, label: s.label }))} onClose={() => setTool("")} />}
      {tool === "work" && <WorkDoneDialog page="pick-desk" onClose={() => setTool("")} />}
      {orderRef && (
        <OrderPanel
          orderRef={orderRef}
          onClose={() => setOrderRef(null)}
          onSlip={() => {
            setPrintFor({ order: orderRef });
            setDialog("print");
          }}
        />
      )}
      <div className={`toast${toast ? " show" : ""}`} role="status" aria-live="polite">
        {toast?.text}
        {toast?.undo && (
          <button type="button" onClick={toast.undo}>
            Undo
          </button>
        )}
      </div>
    </div>
  );
}

function Row({
  line: l,
  selected,
  saving,
  refused,
  fresh,
  onSelect,
  onStatus,
  onNotes,
  onRack,
  onRemove,
  onOrder,
  onFocus,
  extra,
}: {
  extra?: React.ReactNode;
  line: PickLine;
  selected: boolean;
  saving: boolean;
  refused?: string;
  fresh: boolean;
  onSelect: (on: boolean) => void;
  onStatus: (v: string) => void;
  onNotes: (v: string) => void;
  onRack: (v: string) => void;
  onRemove: () => void;
  onOrder: () => void;
  onFocus: (on: boolean) => void;
}) {
  const [notes, setNotes] = useState(l.notes);
  const [rack, setRack] = useState("");
  const editing = useRef(false);
  // Take the server's text unless the person is typing or their save was refused.
  useEffect(() => {
    if (!editing.current && !refused) setNotes(l.notes);
  }, [l.notes, refused]);
  const cls = ["row", isDone(l) && "is-done", fresh && "fresh", saving && "saving", refused && "refused"].filter(Boolean).join(" ");
  const rackCell: ReactNode = l.rack ? (
    <span className="rack">{l.rack}</span>
  ) : l.section === "pickup" ? (
    <span className="chip" style={{ background: "var(--vp-soft)", color: "var(--vp)" }}>{vendorOf(l)}</span>
  ) : (
    <input
      className="rackin"
      placeholder="set"
      aria-label={`Rack for ${l.sku}`}
      value={rack}
      inputMode="numeric"
      onChange={(e) => setRack(e.target.value.replace(/\D/g, ""))}
      onKeyDown={(e) => {
        if (e.key === "Enter" && rack) onRack(rack);
      }}
    />
  );
  return (
    <tr className={cls}>
      <td>
        <input type="checkbox" aria-label={`Select ${l.sku}`} checked={selected} onChange={(e) => onSelect(e.target.checked)} />
      </td>
      <td>{rackCell}</td>
      <td>
        <Sku line={l} /> {l.is_closeout && <span className="chip co" title="Style is on the Closeouts list">Closeout</span>}{" "}
        {l.removed_after_pick && <span className="chip rm" title="Changed in Shopify after it was picked">Removed after pick</span>}
      </td>
      <td>
        <span className={`qty${l.qty > 1 ? " multi" : ""}`}>×{l.qty}</span>
      </td>
      <td>
        <span className="ch">{l.channel}</span>
      </td>
      <td>
        <button type="button" className="ord ord-btn" onClick={onOrder} title="Every line of this order">
          {l.order_ref}
        </button>{" "}
        {(l.is_exchange || isExc(l.order_ref)) && <span className="chip exc">EXC</span>}
      </td>
      <td>
        <select className={`stsel st-${l.status}`} aria-label={`Status for ${l.sku}`} value={l.status} onChange={(e) => onStatus(e.target.value)}>
          {Object.entries(stOpts(l)).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </td>
      <td>
        <input
          className="notein"
          aria-label="Notes"
          placeholder={l.section === "pickup" ? "Conf. #" : "Note"}
          value={notes}
          onFocus={() => {
            editing.current = true;
            onFocus(true);
          }}
          onChange={(e) => setNotes(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setNotes(l.notes);
              editing.current = false;
              (e.target as HTMLInputElement).blur();
            }
          }}
          onBlur={() => {
            editing.current = false;
            onFocus(false);
            if (notes !== l.notes) onNotes(notes);
          }}
        />
        {refused && <div className="stale">{refused}</div>}
      </td>
      {extra}
      <td>
        <button className="icon-btn" type="button" aria-label="Remove line" onClick={onRemove}>
          {Ico.trash}
        </button>
      </td>
    </tr>
  );
}

// ── Side panel: every line of one order, with history ─────────────────

function OrderPanel({ orderRef, onClose, onSlip }: { orderRef: string; onClose: () => void; onSlip: () => void }) {
  const [lines, setLines] = useState<PickLine[] | null>(null);
  const [events, setEvents] = useState<Record<string, LineEvent[]>>({});
  useEffect(() => {
    let live = true;
    void pickDeskApi.orderLines(orderRef).then(async ({ lines: ls }) => {
      if (!live) return;
      setLines(ls);
      const ev = await Promise.all(ls.map((l) => pickDeskApi.events(l.id).then((r) => [l.id, r.events] as const).catch(() => [l.id, []] as const)));
      if (live) setEvents(Object.fromEntries(ev));
    });
    return () => {
      live = false;
    };
  }, [orderRef]);
  return (
    <aside className="side" aria-label={`Order ${orderRef}`}>
      <div className="side-h">
        <h2 className="mono">Order {orderRef}</h2>
        <div className="spacer" />
        <button className="btn sm" type="button" onClick={onSlip}>
          {Ico.print}Order slip
        </button>
        <button className="icon-btn" type="button" aria-label="Close" onClick={onClose}>
          {Ico.close}
        </button>
      </div>
      <div className="side-b">
        {!lines && <div className="hint">Loading…</div>}
        {lines?.map((l) => (
          <div key={l.id} className={`s-${l.section}`} style={{ display: "grid", gap: 6, paddingBottom: 10, borderBottom: "1px solid var(--line)" }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span className="chip sec">{SEC[l.section].label}</span>
              <Sku line={l} />
              <span className={`qty${l.qty > 1 ? " multi" : ""}`}>×{l.qty}</span>
              <span className={`chip st-${l.status}`} style={{ marginLeft: "auto" }}>{stOpts(l)[l.status] ?? l.status}</span>
            </div>
            {(l.rack || l.notes) && (
              <div className="hint">
                {l.rack && <>Rack <b className="mono">{l.rack}</b> </>}
                {l.notes}
              </div>
            )}
            {(events[l.id] ?? []).slice(-6).map((ev) => (
              <div key={ev.id} className="ev">
                {new Date(ev.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · {ev.action}
                {ev.field ? ` ${ev.field}` : ""}
                {ev.new_value ? ` → ${ev.new_value}` : ""} · {ev.actor}
              </div>
            ))}
          </div>
        ))}
      </div>
    </aside>
  );
}

// ── Dialog shell (native <dialog>) ─────────────────────────────────────

function Dialog({ title, head, foot, children, onClose, labelId }: { title: string; head?: ReactNode; foot: ReactNode; children: ReactNode; onClose: () => void; labelId: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={labelId} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="dlg">
        <div className="dlg-h">
          <h2 id={labelId}>{title}</h2>
          {head}
          <div className="spacer" />
          <button className="icon-btn" type="button" aria-label="Close" onClick={onClose}>
            {Ico.close}
          </button>
        </div>
        <div className="dlg-b">{children}</div>
        <div className="dlg-f">{foot}</div>
      </div>
    </dialog>
  );
}

const SECTION_RULES = (
  <div className="rules">
    <div className="rule"><b><span className="chip sec s-wholesale">Wholesale</span></b>Channel is WHOLESALE, FGO or Faire, or the store is WDO, KOS or IA</div>
    <div className="rule"><b><span className="chip sec s-sale">Sale / Numeros</span></b>SKU starts with # (#GL2242X#12806…). Rack is the number after the second #</div>
    <div className="rule"><b><span className="chip sec s-warehouse">Warehouse</span></b>Style starts with a number (1447-…). Rack fills from earlier picks of that style</div>
    <div className="rule"><b><span className="chip sec s-pickup">Vendor pickups</span></b>Style starts with letters (MQ, CB, AD…). Grouped by vendor code</div>
  </div>
);

// ── Add / Import: CSV file · Paste rows · Type it in ───────────────────

function ImportDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (ids: string[], text: string) => void }) {
  const [tab, setTab] = useState<"csv" | "paste" | "manual">("csv");
  const [src, setSrc] = useState<{ kind: "csv" | "paste"; file_name?: string; content_b64?: string; text?: string } | null>(null);
  const [paste, setPaste] = useState("");
  const [channel, setChannel] = useState("SHOPIFY");
  const [force, setForce] = useState<Section | "">("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const runPreview = useCallback(
    async (s: typeof src) => {
      if (!s) return;
      setError("");
      try {
        setPreview(await pickDeskApi.previewImport({ ...s, default_channel: channel, force_section: force || null }));
      } catch (e) {
        setPreview(null);
        setError(e instanceof Error ? e.message : "Couldn't read that.");
      }
    },
    [channel, force],
  );
  useEffect(() => {
    void runPreview(src);
  }, [src, runPreview]);

  const readFile = async (f: File) => setSrc({ kind: "csv", file_name: f.name, content_b64: await fileToBase64(f) });
  const commit = async () => {
    if (!src || !preview) return;
    setBusy(true);
    try {
      const res = await pickDeskApi.commitImport({ ...src, column_map: preview.column_map, default_channel: channel, force_section: force || null, expected: preview.counts });
      onAdded([], `Added ${res.counts.added} line${res.counts.added === 1 ? "" : "s"}${res.counts.duplicates ? ` · ${res.counts.duplicates} already on the board` : ""}`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed.");
      setBusy(false);
    }
  };

  const head = (
    <div className="seg" role="group" aria-label="Import method">
      {(["csv", "paste", "manual"] as const).map((t) => (
        <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>
          {{ csv: "CSV file", paste: "Paste rows", manual: "Type it in" }[t]}
        </button>
      ))}
    </div>
  );

  if (tab === "manual") return <ManualAdd head={head} onClose={onClose} onAdded={onAdded} />;

  const c = preview?.counts;
  return (
    <Dialog
      title="Add lines"
      labelId="impTitle"
      head={head}
      onClose={onClose}
      foot={
        <>
          <span className="info">{c ? `${c.added} to add${c.duplicates ? ` · ${c.duplicates} duplicates skipped` : ""}${c.rack_memory ? ` · ${c.rack_memory} racks from memory` : ""}` : "Choose a file or paste rows to see what gets added."}</span>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn primary" type="button" disabled={!c?.added || busy} onClick={() => void commit()}>
            {busy ? "Adding…" : `Add ${c?.added ?? 0} lines`}
          </button>
        </>
      }
    >
      {tab === "csv" ? (
        <label
          className={`drop${over ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files[0];
            if (f) void readFile(f);
          }}
        >
          <input type="file" accept=".csv,.tsv,.txt,text/csv" onChange={(e) => e.target.files?.[0] && void readFile(e.target.files[0])} />
          <b>{src?.file_name ?? "Drop a CSV here or choose a file"}</b>
          <span>Shopify order export, ShipStation export, or a download of the Pick List tab</span>
        </label>
      ) : (
        <div className="field">
          <label htmlFor="pasteBox">Rows copied from the sheet or a spreadsheet</label>
          <textarea id="pasteBox" value={paste} onChange={(e) => setPaste(e.target.value)} onBlur={() => paste.trim() && setSrc({ kind: "paste", text: paste })} placeholder={"1447-Sage-6\t58\tSHOPIFY\t244051\n#GL2242X#12806 Red-M\t\tSHOPIFY\t244052"} />
          <span className="hint">Click outside the box to read it.</span>
        </div>
      )}
      <div className="maprow">
        <div className="field">
          <label htmlFor="defCh">Channel if missing</label>
          <select id="defCh" value={channel} onChange={(e) => setChannel(e.target.value)}>
            {CHANNELS.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="putIn">Put lines in</label>
          <select id="putIn" value={force} onChange={(e) => setForce(e.target.value as Section | "")}>
            <option value="">Decide from each SKU</option>
            {SECTIONS.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
      </div>
      {error && <div className="detect" style={{ background: "var(--bad-soft)", color: "var(--bad)" }}>{error}</div>}
      {preview && (
        <>
          <div className="detect">
            {preview.format_label}
            <span>
              {c?.read} rows read · {SECTIONS.map((s) => `${s.label} ${c?.sections?.[s.id] ?? 0}`).join(" · ")}
            </span>
          </div>
          <div className="scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>SKU</th><th>Order #</th><th>Channel</th><th>Qty</th><th>Rack</th><th>Section</th><th />
                </tr>
              </thead>
              <tbody>
                {preview.rows.slice(0, 200).map((r) => (
                  <tr key={r.row} className={r.result === "add" ? "" : "dup"}>
                    <td className="mono">{r.sku}</td>
                    <td className="mono">{r.order}</td>
                    <td>{r.channel}</td>
                    <td>{r.qty ?? ""}</td>
                    <td className="mono">{r.rack}{r.rack_source === "memory" && <span className="chip mem" style={{ marginLeft: 4 }}>memory</span>}</td>
                    <td>{r.section && <span className={`chip sec s-${r.section}`}>{SEC[r.section].label}</span>}</td>
                    <td className="hint">{r.result === "add" ? "" : r.error || r.result.replace("_", " ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {SECTION_RULES}
    </Dialog>
  );
}

function ManualAdd({ head, onClose, onAdded }: { head: ReactNode; onClose: () => void; onAdded: (ids: string[], text: string) => void }) {
  const [f, setF] = useState({ sku: "", order: "", channel: "SHOPIFY", qty: "1", rack: "", section: "auto", notes: "" });
  const [guess, setGuess] = useState<LinePreview | null>(null);
  const [error, setError] = useState("");
  const skuRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!f.sku.trim() || !f.order.trim()) return setGuess(null);
    const t = window.setTimeout(() => {
      void pickDeskApi
        .preview({ sku: f.sku, order: f.order, channel: f.channel, qty: f.qty, rack: f.rack, section: f.section === "auto" ? null : f.section })
        .then(setGuess)
        .catch(() => setGuess(null));
    }, 250);
    return () => window.clearTimeout(t);
  }, [f.sku, f.order, f.channel, f.qty, f.rack, f.section]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const add = async () => {
    setError("");
    try {
      const res = await pickDeskApi.add({ sku: f.sku, order: f.order, channel: f.channel, qty: f.qty, rack: f.rack, section: f.section === "auto" ? null : f.section, notes: f.notes });
      onAdded([res.line.id], `Added ${res.line.sku} to ${SEC[res.line.section].label}`);
      setF((x) => ({ ...x, sku: "", qty: "1", rack: "", notes: "" }));
      skuRef.current?.focus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't add.");
    }
  };
  return (
    <Dialog
      title="Add lines"
      labelId="impTitle"
      head={head}
      onClose={onClose}
      foot={
        <>
          <span className="info">Order # and channel stay filled after each add, for orders with several lines.</span>
          <button className="btn" type="button" onClick={onClose}>Done</button>
          <button className="btn primary" type="button" disabled={!f.sku.trim() || !f.order.trim()} onClick={() => void add()}>Add line</button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
        style={{ display: "grid", gap: 14 }}
      >
        <div className="maprow">
          <div className="field"><label htmlFor="m-sku">SKU</label><input id="m-sku" ref={skuRef} autoFocus required placeholder="1447-Sage-6" autoComplete="off" value={f.sku} onChange={set("sku")} /></div>
          <div className="field"><label htmlFor="m-order">Order #</label><input id="m-order" required placeholder="244051" value={f.order} onChange={set("order")} /></div>
          <div className="field">
            <label htmlFor="m-ch">Channel</label>
            <select id="m-ch" value={f.channel} onChange={set("channel")}>{CHANNELS.map((c) => <option key={c}>{c}</option>)}</select>
          </div>
          <div className="field"><label htmlFor="m-qty">Qty</label><input id="m-qty" type="number" min={1} value={f.qty} onChange={set("qty")} /></div>
          <div className="field"><label htmlFor="m-rack">Rack</label><input id="m-rack" placeholder="Fills from style" value={f.rack} onChange={set("rack")} /></div>
          <div className="field">
            <label htmlFor="m-sec">Section</label>
            <select id="m-sec" value={f.section} onChange={set("section")}>
              <option value="auto">Decide from SKU</option>
              {SECTIONS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
        </div>
        <div className="field"><label htmlFor="m-notes">Notes</label><input id="m-notes" placeholder="Optional" value={f.notes} onChange={set("notes")} /></div>
        <div className="hint">
          {guess ? (
            <>
              Goes to <span className={`chip sec s-${guess.section}`}>{SEC[guess.section].label}</span>
              {guess.rack && <> · rack <b className="mono">{guess.rack}</b>{guess.rack_source === "memory" ? " (from memory)" : ""}</>}
              {guess.vendor_code && <> · vendor {guess.vendor_code}</>}
              {guess.is_closeout && <> · <span className="chip co">Closeout</span></>}
              {guess.duplicate_of && <> · <span className="chip bad">Already on the board</span></>}
            </>
          ) : (
            "Type a SKU and order to see where it goes."
          )}
        </div>
        {error && <div className="detect" style={{ background: "var(--bad-soft)", color: "var(--bad)" }}>{error}</div>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

// ── Pick sheet ─────────────────────────────────────────────────────────

function PrintDialog({ initial, onClose }: { initial: { section?: Section | "all"; order?: string }; onClose: () => void }) {
  const [group, setGroup] = useState<"section" | "order">("section");
  const [section, setSection] = useState<Section | "all">(initial.section ?? "all");
  const [openOnly, setOpenOnly] = useState(true);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  useEffect(() => {
    let live = true;
    void pickDeskApi
      .pickSheet({ section: section === "all" ? "" : section, group: initial.order ? "order" : group, order_ref: initial.order, include_finished: !openOnly })
      .then((s) => live && setSheet(s))
      .catch(() => live && setSheet(null));
    return () => {
      live = false;
    };
  }, [group, section, openOnly, initial.order]);
  const print = () => {
    if (!sheet) return;
    document.body.classList.add("pdx-printing");
    window.print();
    document.body.classList.remove("pdx-printing");
    void pickDeskApi.markPrinted(sheet.groups.flatMap((g) => g.lines.map((l) => l.id)), sheet.title).catch(() => undefined);
  };
  const date = new Date().toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
  return (
    <Dialog
      title="Pick sheet"
      labelId="prTitle"
      onClose={onClose}
      head={
        !initial.order && (
          <>
            <select className="sel" aria-label="Group by" value={group} onChange={(e) => setGroup(e.target.value as "section" | "order")}>
              <option value="section">By section, rack order</option>
              <option value="order">By order</option>
            </select>
            <select className="sel" aria-label="Section" value={section} onChange={(e) => setSection(e.target.value as Section | "all")}>
              <option value="all">All sections</option>
              {SECTIONS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
            <label className="split hint">
              <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} /> Leave out finished lines
            </label>
          </>
        )
      }
      foot={
        <>
          <span className="info">{sheet ? `${sheet.line_count} lines on this sheet` : "Loading…"}</span>
          <button className="btn primary" type="button" disabled={!sheet?.line_count} onClick={print}>
            {Ico.print}Print
          </button>
        </>
      }
    >
      <div className="paperwrap">
        <div className="paper">
          <div className="ph">
            <h3>{initial.order ? `Order slip · ${initial.order}` : sheet?.title ?? "Pick list"}</h3>
            <div>
              {date}
              <br />
              {sheet?.line_count ?? 0} lines · {sheet?.order_count ?? 0} orders
            </div>
          </div>
          {sheet && sheet.line_count === 0 && <p>Nothing left to pick here.</p>}
          {sheet?.groups.map((g) => {
            const pickup = g.section === "pickup";
            return (
              <div key={g.key}>
                <h4>
                  {g.label}
                  <span>{g.lines.length} lines</span>
                </h4>
                <table>
                  <thead>
                    <tr>
                      <th />
                      <th>{pickup ? "Vendor" : "Rack"}</th>
                      <th>SKU</th>
                      <th>Qty</th>
                      <th>Order #</th>
                      <th>{pickup ? "Conf. #" : "Channel"}</th>
                      <th>Notes / OOS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="box"><i /></td>
                        <td className="rk">{pickup ? l.vendor_code : l.rack}</td>
                        <td>{l.sku}</td>
                        <td>{l.qty}</td>
                        <td>{l.order_ref}</td>
                        <td>{pickup ? l.vendor_conf : l.channel}</td>
                        <td className="ln">{l.finished ? l.status_label : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
          <div className="pf">
            <span>Picked by</span>
            <span>Checked by</span>
            <span>Time</span>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
