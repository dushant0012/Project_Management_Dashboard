import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  openPickDeskStream, pickDeskApi, PickDeskError,
  type ImportResult, type Me, type NewLine, type PickDeskSettings, type PickLine, type Section, type StatusFilter, type Summary,
} from "../../lib/pickDeskApi";
import {
  channelKey, compareLines, DEFAULT_FILTERS, emptySummary, matchesFilters, PICK_CHANNELS, PICK_STORE_LABELS, STATUS_FILTERS, SECTION_ORDER, type BoardFilters,
} from "../../lib/pickDeskModel";

export type Toast = { id: number; text: string; tone: "info" | "error"; action?: { label: string; run: () => void } };
export type PatchResult = { ok: true; line: PickLine } | { ok: false; error: PickDeskError | Error };
type Undo = { label: string; run: () => Promise<void> };

const FLASH_MS = 2800;
const POLL_MS = 15000;
const UNDO_TOAST_MS = 6000;
const STATUS_VALUES = new Set<string>(STATUS_FILTERS.map(s => s.value));

const sorted = (lines: PickLine[]) => [...lines].sort(compareLines);

export function usePickDesk() {
  const [params, setParams] = useSearchParams();
  const filters: BoardFilters = useMemo(() => {
    const section = params.get("section") as Section | null;
    const status = params.get("status") || "";
    const store = params.get("store") || "";
    return {
      section: section && SECTION_ORDER.includes(section) ? section : "",
      status: (STATUS_VALUES.has(status) ? status : DEFAULT_FILTERS.status) as StatusFilter,
      store: Object.prototype.hasOwnProperty.call(PICK_STORE_LABELS, store) ? store : "",
      channel: channelKey(params.get("channel") || ""),
      q: params.get("q") || "",
    };
  }, [params]);

  // Typing updates the box at once; the URL (and the filter) follows 150 ms later.
  const [qInput, setQInput] = useState(filters.q);
  useEffect(() => { setQInput(filters.q); }, [filters.q]);
  useEffect(() => {
    if (qInput === filters.q) return;
    const t = window.setTimeout(() => setFilter({ q: qInput }), 150);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qInput]);

  const setFilter = useCallback((patch: Partial<BoardFilters>) => {
    setParams(prev => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(patch)) {
        const empty = value === "" || (key === "status" && value === DEFAULT_FILTERS.status);
        if (empty) next.delete(key); else next.set(key, String(value));
      }
      return next;
    }, { replace: true });
  }, [setParams]);
  const clearFilters = useCallback(() => { setQInput(""); setParams(new URLSearchParams(), { replace: true }); }, [setParams]);

  const [me, setMe] = useState<Me | null>(null);
  const [meError, setMeError] = useState<PickDeskError | null>(null);
  const [settings, setSettings] = useState<PickDeskSettings | null>(null);
  const [lines, setLines] = useState<PickLine[]>([]);
  const [summary, setSummary] = useState<Summary>(emptySummary);
  const [today, setToday] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<"live" | "reconnecting">("live");
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [flash, setFlash] = useState<Set<string>>(new Set());
  // Lines that stopped matching the filters stay in place until the next reload.
  const [pinned, setPinned] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toasts, setToasts] = useState<Toast[]>([]);

  const linesRef = useRef(lines); linesRef.current = lines;
  const filtersRef = useRef(filters); filtersRef.current = filters;
  const pinnedRef = useRef(pinned); pinnedRef.current = pinned;
  const undoStack = useRef<Undo[]>([]);
  const toastId = useRef(0);

  const toast = useCallback((text: string, opts: { tone?: Toast["tone"]; action?: Toast["action"]; ttl?: number } = {}) => {
    const id = ++toastId.current;
    setToasts(list => [...list.slice(-3), { id, text, tone: opts.tone || "info", action: opts.action }]);
    window.setTimeout(() => setToasts(list => list.filter(t => t.id !== id)), opts.ttl ?? 4500);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts(list => list.filter(t => t.id !== id)), []);

  // ── Loading ────────────────────────────────────────────────────────────────
  const loadSeq = useRef(0);
  const reload = useCallback(async (quiet = false) => {
    const seq = ++loadSeq.current;
    if (!quiet) setRefreshing(true);
    try {
      const [list, sum] = await Promise.all([pickDeskApi.listAll(filtersRef.current.status), pickDeskApi.summary()]);
      if (seq !== loadSeq.current) return;
      setLines(sorted(list.lines));
      setSummary(sum.sections);
      setToday(list.today);
      setError(null);
      setPinned(new Set());
      setSelected(prev => new Set([...prev].filter(id => list.lines.some(l => l.id === id))));
      setLastUpdated(Date.now());
      setLoaded(true);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setError(e instanceof Error ? e.message : "Could not load the board.");
    } finally {
      if (seq === loadSeq.current) setRefreshing(false);
    }
  }, []);
  const reloadRef = useRef(reload); reloadRef.current = reload;

  useEffect(() => {
    let live = true;
    pickDeskApi.me().then(m => { if (live) setMe(m); }).catch(e => { if (live) setMeError(e as PickDeskError); });
    pickDeskApi.settings().then(s => { if (live) setSettings(s); }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  useEffect(() => { if (me?.picker) void reload(); }, [me?.picker, filters.status, reload]);

  // ── Live updates ───────────────────────────────────────────────────────────
  const upsert = useCallback((line: PickLine, opts: { fromStream?: boolean } = {}) => {
    const f = filtersRef.current;
    const before = linesRef.current.find(l => l.id === line.id);
    if (before && before.version > line.version) return; // an older copy never wins
    if (before) {
      const wasShown = matchesFilters(before, f) || pinnedRef.current.has(line.id);
      if (wasShown && !matchesFilters(line, f)) setPinned(p => new Set(p).add(line.id));
    }
    setLines(prev => {
      const i = prev.findIndex(l => l.id === line.id);
      if (i < 0) return sorted([...prev, line]);
      const next = prev.slice();
      next[i] = line;
      const moved = compareLines(prev[i], line) !== 0;
      return moved ? sorted(next) : next;
    });
    if (!before && opts.fromStream) {
      setFlash(s => new Set(s).add(line.id));
      window.setTimeout(() => setFlash(s => { const n = new Set(s); n.delete(line.id); return n; }), FLASH_MS);
    }
    setLastUpdated(Date.now());
  }, []);

  const drop = useCallback((id: string) => {
    setLines(prev => prev.filter(l => l.id !== id));
    setSelected(s => { if (!s.has(id)) return s; const n = new Set(s); n.delete(id); return n; });
  }, []);

  useEffect(() => {
    if (!me?.picker) return;
    let es: EventSource | null = null;
    let poll: number | undefined;
    const startPolling = () => { if (poll === undefined) poll = window.setInterval(() => void reloadRef.current(true), POLL_MS); };
    const stopPolling = () => { if (poll !== undefined) { window.clearInterval(poll); poll = undefined; } };
    try {
      es = openPickDeskStream();
    } catch { setLive("reconnecting"); startPolling(); return stopPolling; }
    es.onopen = () => { setLive("live"); if (poll !== undefined) { stopPolling(); void reloadRef.current(true); } };
    es.onerror = () => { setLive("reconnecting"); startPolling(); };
    const parse = (e: Event) => { try { return JSON.parse((e as MessageEvent).data); } catch { return null; } };
    es.addEventListener("line.created", e => { const d = parse(e); if (d?.line) upsert(d.line, { fromStream: true }); });
    es.addEventListener("line.updated", e => { const d = parse(e); if (d?.line) upsert(d.line); });
    es.addEventListener("line.archived", e => { const d = parse(e); if (d?.line) drop(d.line.id); });
    es.addEventListener("summary", e => { const d = parse(e); if (d?.summary) setSummary(d.summary); });
    es.addEventListener("resync", () => void reloadRef.current(true));
    return () => { es?.close(); stopPolling(); };
  }, [me?.picker, upsert, drop]);

  // ── Derived ────────────────────────────────────────────────────────────────
  const visible = useMemo(
    () => lines.filter(l => matchesFilters(l, filters) || (pinned.has(l.id) && matchesFilters(l, { ...filters, status: "all" }))),
    [lines, filters, pinned]);
  const channels = useMemo(
    () => [...new Set([...PICK_CHANNELS, ...(settings?.channels || []), ...lines.map(l => l.channel)].map(channelKey))].sort(),
    [lines, settings]);
  const canWork = !!me?.picker;
  const canLead = !!me?.lead;
  const isOwner = !!me?.owner;

  // Tiles follow the live stream; this also refreshes them right after a local change.
  const summaryTimer = useRef<number | undefined>(undefined);
  const refreshSummary = useCallback(() => {
    window.clearTimeout(summaryTimer.current);
    summaryTimer.current = window.setTimeout(() => {
      pickDeskApi.summary().then(s => setSummary(s.sections)).catch(() => undefined);
    }, 300);
  }, []);
  useEffect(() => () => window.clearTimeout(summaryTimer.current), []);

  // ── Changes ────────────────────────────────────────────────────────────────
  const patch = useCallback(async (line: PickLine, changes: Parameters<typeof pickDeskApi.patch>[2]): Promise<PatchResult> => {
    const before: Record<string, unknown> = {};
    for (const key of Object.keys(changes) as (keyof typeof changes)[]) before[key] = line[key as keyof PickLine];
    try {
      const out = await pickDeskApi.patch(line.id, line.version, changes);
      upsert(out.line);
      refreshSummary();
      if (out.filled_count > 0) {
        toast(`Rack ${out.line.rack} filled on ${out.filled_count} other ${out.filled_count === 1 ? "line" : "lines"} of style ${out.line.style}.`);
        void reloadRef.current(true);
      }
      undoStack.current.push({
        label: "change",
        run: async () => {
          const current = linesRef.current.find(l => l.id === line.id);
          if (!current) return;
          const back = await pickDeskApi.patch(current.id, current.version, before as typeof changes);
          upsert(back.line);
        },
      });
      undoStack.current = undoStack.current.slice(-20);
      return { ok: true, line: out.line };
    } catch (e) {
      const error = e as PickDeskError;
      if (error instanceof PickDeskError && error.code === "stale" && error.current) upsert(error.current);
      return { ok: false, error };
    }
  }, [refreshSummary, toast, upsert]);

  const removeLine = useCallback(async (line: PickLine) => {
    try {
      await pickDeskApi.archive(line.id, line.version);
      drop(line.id);
      refreshSummary();
      const restore = async () => {
        try { const out = await pickDeskApi.restore(line.id); upsert(out.line); void reloadRef.current(true); }
        catch (e) { toast((e as Error).message, { tone: "error" }); }
      };
      toast(`Removed ${line.sku}.`, { ttl: UNDO_TOAST_MS, action: { label: "Undo", run: () => void restore() } });
      undoStack.current.push({ label: "remove", run: restore });
    } catch (e) {
      const error = e as PickDeskError;
      if (error.code === "stale" && error.current) upsert(error.current);
      toast(error.message, { tone: "error" });
    }
  }, [drop, refreshSummary, toast, upsert]);

  const bulk = useCallback(async (action: "picked" | "oos" | "move" | "archive", section?: Section) => {
    const items = linesRef.current.filter(l => selected.has(l.id)).map(l => ({ id: l.id, version: l.version }));
    if (!items.length) return;
    try {
      const out = await pickDeskApi.bulk(items, action, section);
      if (action === "archive") out.lines.forEach(l => drop(l.id)); else out.lines.forEach(l => upsert(l));
      setSelected(new Set());
      refreshSummary();
      toast(`${out.count} ${out.count === 1 ? "line" : "lines"} updated.`);
    } catch (e) {
      const error = e as PickDeskError;
      toast(error.code === "stale"
        ? `${error.staleIds.length} of the selected lines were changed by someone else. Nothing was changed.`
        : error.message, { tone: "error" });
      if (error.code === "stale") void reloadRef.current(true);
    }
  }, [drop, refreshSummary, selected, toast, upsert]);

  const addLine = useCallback(async (body: NewLine) => {
    const out = await pickDeskApi.add(body);
    upsert(out.line);
    if (out.filled_count > 0) { toast(`Rack ${out.line.rack} filled on ${out.filled_count} other ${out.filled_count === 1 ? "line" : "lines"}.`); void reloadRef.current(true); }
    else void pickDeskApi.summary().then(s => setSummary(s.sections)).catch(() => undefined);
    return out.line;
  }, [toast, upsert]);

  /** After an import: say what happened, offer Undo (24 h window on the server), and reload. */
  const finishImport = useCallback((out: ImportResult) => {
    const c = out.counts;
    const skipped = c.duplicates + c.no_sku + c.invalid + c.fulfilled + c.finished;
    const other = skipped - c.duplicates;
    const parts = [`Added ${c.added} ${c.added === 1 ? "line" : "lines"} (${out.format_label})`];
    if (c.duplicates) parts.push(`Skipped ${c.duplicates} already on the board`);
    if (other > 0) parts.push(`${other} other ${other === 1 ? "row was" : "rows were"} skipped`);
    const run = async () => {
      try {
        const u = await pickDeskApi.undoImport(out.batch.id);
        toast(`Import undone. ${u.lines_removed} ${u.lines_removed === 1 ? "line" : "lines"} removed.`);
      } catch (e) { toast((e as Error).message, { tone: "error", ttl: 8000 }); }
      void reloadRef.current(true);
    };
    toast(`${parts.join(". ")}.`, { ttl: 12000, action: { label: "Undo import", run: () => void run() } });
    void reloadRef.current(true);
  }, [toast]);

  const undo = useCallback(async () => {
    const last = undoStack.current.pop();
    if (!last) { toast("Nothing to undo."); return; }
    try { await last.run(); toast("Undone."); } catch (e) { toast((e as Error).message, { tone: "error" }); }
  }, [toast]);

  const toggleSelect = useCallback((id: string) => setSelected(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }), []);
  const selectAllVisible = useCallback((on: boolean) => setSelected(on ? new Set(visible.map(l => l.id)) : new Set()), [visible]);

  return {
    filters, setFilter, clearFilters, qInput, setQInput,
    me, meError, settings, canWork, canLead, isOwner,
    lines, visible, summary, today, loaded, refreshing, error, live, lastUpdated, channels,
    flash, selected, toggleSelect, selectAllVisible, clearSelection: () => setSelected(new Set()),
    toasts, toast, dismissToast,
    reload: () => reload(false), patch, removeLine, bulk, addLine, finishImport, undo,
  };
}
