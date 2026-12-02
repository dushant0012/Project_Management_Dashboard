import ColorableTable from "../table/ColorableTable";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, Camera, Loader2 } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { ProductTablePagination } from "../ProductTableChrome";
import { WorkfolioRecordModal } from "./WorkfolioRecordModal";
import { WorkfolioScreenshotViewer } from "./WorkfolioScreenshotViewer";
import { appClassification, formatDuration, idleShareLabel, metricsForEmployee, reportingDay, sourceFreshness, WORKFOLIO_DATE_PRESETS, type WorkfolioEmployeeRecord } from "../../lib/workfolioCustomTemplate";

type Props = {
  pageId: string;
  employee: WorkfolioEmployeeRecord;
  startDate: string;
  endDate: string;
  reportingTimeZone?: string;
  canViewScreenshots: boolean;
  onClose: () => void;
  initialDate?: string;
  datePreset: string;
  dateLoading: boolean;
  onDatePresetChange: (preset: string) => void;
  rowPosition?: number;
  rowCount?: number;
  onPreviousRow?: () => void;
  onNextRow?: () => void;
};

type AppsResponse = Awaited<ReturnType<typeof api.customPageWorkfolio.getApps>>;
type Shot = Awaited<ReturnType<typeof api.customPageWorkfolio.getScreenshots>>["screenshots"][number];

function displayDate(value: string): string {
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function captureTime(value: string | null): string {
  const parsed = value ? new Date(value) : null;
  return !parsed || Number.isNaN(parsed.getTime()) ? "Capture time unavailable" : `${parsed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;
}

function sameShot(left: Shot, right: Shot): boolean {
  return left.capture_key ? left.capture_key === right.capture_key : left.image_url === right.image_url && left.captured_at === right.captured_at;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === "object") {
    const detail = (error as { detail?: unknown; message?: unknown }).detail;
    const message = (error as { message?: unknown }).message;
    if (typeof detail === "string") return detail;
    if (typeof message === "string") return message;
  }
  return fallback;
}

const CLASS_TONE: Record<ReturnType<typeof appClassification>, string> = {
  Productive: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  Unproductive: "bg-rose-500/10 text-rose-600 dark:text-rose-400",
  Neutral: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  Unclassified: "bg-dark-bg3 text-dark-text3",
};

function EmployeeScreenshots({ pageId, email, date, onPreview, onShotsChange }: { pageId: string; email: string; date: string; onPreview: (shot: Shot) => void; onShotsChange: (shots: Shot[] | null) => void }) {
  const [shots, setShots] = useState<Shot[]>([]);
  const [offset, setOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const pages = useRef(new Map<number, Awaited<ReturnType<typeof api.customPageWorkfolio.getScreenshots>>>());
  const recoveredImages = useRef(false);
  const onShotsChangeRef = useRef(onShotsChange);
  onShotsChangeRef.current = onShotsChange;

  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const requestedOffsets = pages.current.has(offset) ? [...pages.current.keys()].sort((a, b) => a - b) : [offset];
    const loadPages = async () => {
      const nextPages = new Map(pages.current);
      for (const pageOffset of requestedOffsets) {
        const result = await api.customPageWorkfolio.getScreenshots(pageId, email, date, pageOffset, 24, retry > 0, controller.signal);
        if (!current) return;
        if (result.email.trim().toLowerCase() !== email.trim().toLowerCase() || result.date !== date) throw new Error("Screenshots did not match this employee and date.");
        if (!result.available) throw new Error(result.limitation || "Screenshots are unavailable for this employee and date.");
        nextPages.set(pageOffset, result);
      }
      if (!current) return;
      pages.current = nextPages;
      const records = [...nextPages.entries()].sort(([a], [b]) => a - b);
      const unique = new Map<string, Shot>();
      for (const [, page] of records) for (const shot of page.screenshots) {
        if (shot.image_url.startsWith("https://")) unique.set(shot.capture_key || `${shot.image_url}:${shot.captured_at}`, shot);
      }
      setShots([...unique.values()]);
      setBrokenImages({});
      onShotsChangeRef.current([...unique.values()]);
      const [lastOffset, lastPage] = records[records.length - 1];
      setNextOffset(lastPage.has_more && lastPage.next_offset != null && lastPage.next_offset > lastOffset ? lastPage.next_offset : null);
    };
    void loadPages().catch(reason => {
      if (current) {
        if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) { pages.current.clear(); setShots([]); setNextOffset(null); onShotsChangeRef.current(null); }
        setError(errorMessage(reason, "Unable to load screenshots."));
      }
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; controller.abort(); };
  }, [pageId, date, email, offset, retry]);

  const imageFailed = (url: string) => {
    setBrokenImages(previous => ({ ...previous, [url]: true }));
    if (!recoveredImages.current) {
      recoveredImages.current = true;
      setRetry(value => value + 1);
    }
  };

  return <div className="space-y-3">
    {error && <div role="alert" className="flex items-center justify-between gap-3 py-3 text-xs text-dark-text3"><span>{error}</span><button type="button" onClick={() => setRetry(value => value + 1)} className="shrink-0 font-semibold underline">Retry</button></div>}
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
      {shots.map((shot, index) => <button key={shot.capture_key || `${shot.image_url}-${shot.captured_at}-${index}`} type="button" disabled={Boolean(brokenImages[shot.image_url])} onClick={() => onPreview(shot)} className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg transition hover:border-indigo-400 disabled:cursor-default" aria-label={`Open screenshot captured ${captureTime(shot.captured_at)}`}>
        <div className="relative flex aspect-video items-center justify-center bg-dark-bg3">
          {brokenImages[shot.image_url] ? <span className="px-2 text-center text-xs text-dark-text3">Image unavailable or expired</span> : <img src={shot.image_url} alt={shot.app_title || "Employee activity screenshot"} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => imageFailed(shot.image_url)} className="h-full w-full object-cover" />}
          <time dateTime={shot.captured_at || undefined} className="pointer-events-none absolute inset-x-2 bottom-2 rounded-md bg-slate-950/75 px-2 py-1 text-left text-[10px] font-medium text-white shadow-sm">{captureTime(shot.captured_at)}</time>
        </div>
      </button>)}
    </div>
    {!loading && Object.keys(brokenImages).length > 0 && <button type="button" onClick={() => setRetry(value => value + 1)} className="text-xs font-semibold underline">Refresh screenshot links</button>}
    {loading && <p role="status" className="flex items-center justify-center gap-2 py-4 text-xs text-dark-text3"><Loader2 className="h-4 w-4 animate-spin" /> Loading screenshots…</p>}
    {!loading && !error && !shots.length && <p className="py-4 text-center text-xs text-dark-text3">No screenshots are available for this day.</p>}
    {!loading && !error && nextOffset != null && <button type="button" onClick={() => setOffset(nextOffset)} className="rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-xs font-medium text-dark-text2 hover:bg-dark-bg3">Load more screenshots</button>}
  </div>;
}

export default function WorkfolioEmployeeDetail({ pageId, employee, startDate, endDate, reportingTimeZone = "UTC", canViewScreenshots, onClose, initialDate, datePreset, dateLoading, onDatePresetChange, rowPosition, rowCount, onPreviousRow, onNextRow }: Props) {
  const appsCache = useRef(new Map<string, AppsResponse>());
  const screenshotsSectionRef = useRef<HTMLElement>(null);
  const dates = useMemo(() => Array.from(new Set([...employee.days.map(day => day.date), ...Object.keys(employee.appDays)])).filter(date => date >= startDate && date <= endDate).sort(), [employee.days, employee.appDays, startDate, endDate]);
  const [selectedDate, setSelectedDate] = useState(() => dates.includes(initialDate || "") ? initialDate! : dates[0] || "");
  const [apps, setApps] = useState<{ key: string; data: AppsResponse } | null>(null);
  const [appsLoad, setAppsLoad] = useState<{ key: string; state: "loading" | "loaded" | "error"; message?: string } | null>(null);
  const [periodRevision, setPeriodRevision] = useState(0);
  const [screenshotsOpen, setScreenshotsOpen] = useState(false);
  const [previewShots, setPreviewShots] = useState<Shot[]>([]);
  const [previewState, setPreview] = useState<(Shot & { context: string }) | null>(null);
  const [recordPage, setRecordPage] = useState(1);
  const email = employee.email || "";
  const requestKey = `${pageId}:${email}:${selectedDate}:${reportingTimeZone}:records`;
  const preview = previewState?.context === requestKey && canViewScreenshots ? previewState : null;
  const previewIndex = preview ? previewShots.findIndex(shot => sameShot(preview, shot)) : -1;
  const selectionKey = `${email || employee.name}:${startDate}:${endDate}:${initialDate || ""}`;
  const selectionRef = useRef(selectionKey);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setPeriodRevision(value => value + 1);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const initial = dates.includes(initialDate || "") ? initialDate! : dates[0] || "";
    if (selectionRef.current !== selectionKey) {
      selectionRef.current = selectionKey;
      setSelectedDate(initial);
    } else setSelectedDate(current => dates.includes(current) ? current : initial);
  }, [selectionKey, initialDate, dates]);

  useEffect(() => {
    setScreenshotsOpen(false);
    setPreviewShots([]);
    setPreview(null);
    setRecordPage(1);
  }, [email, selectedDate, canViewScreenshots]);

  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    if (!email || !selectedDate || !dates.includes(selectedDate)) {
      setApps(null);
      setAppsLoad({ key: requestKey, state: "error", message: "Employee email or reporting date is unavailable; app records cannot be requested." });
      return;
    }
    const cached = appsCache.current.get(requestKey);
    if (cached && !sourceFreshness(cached).stale) {
      setApps({ key: requestKey, data: cached });
      setAppsLoad({ key: requestKey, state: "loaded" });
      return;
    }
    setApps(null);
    setAppsLoad({ key: requestKey, state: "loading" });
    api.customPageWorkfolio.getApps(pageId, selectedDate, selectedDate, email, false, true, controller.signal).then(result => {
      if (!current) return;
      if (result.email.trim().toLowerCase() !== email.trim().toLowerCase()) throw new Error("App history did not match this employee.");
      appsCache.current.set(requestKey, result);
      setApps({ key: requestKey, data: result });
      setAppsLoad({ key: requestKey, state: "loaded" });
    }).catch(reason => {
      if (current) {
        if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) { appsCache.current.clear(); setApps(null); }
        setAppsLoad({ key: requestKey, state: "error", message: errorMessage(reason, "Unable to load app records.") });
      }
    });
    return () => { current = false; controller.abort(); };
  }, [pageId, email, selectedDate, requestKey, dates, periodRevision]);

  const loadedApps = apps?.key === requestKey ? apps.data : null;
  const currentAppsLoad = appsLoad?.key === requestKey ? appsLoad : { key: requestKey, state: "loading" as const };
  const appRecords = useMemo(() => loadedApps?.appDays[selectedDate]?.records || [], [loadedApps, selectedDate]);
  const recordPages = Math.max(1, Math.ceil(appRecords.length / 25));
  const activeRecordPage = Math.min(recordPage, recordPages);
  const openPreview = (shot: Shot) => {
    setPreview({ ...shot, context: requestKey });
  };
  const movePreview = (offset: -1 | 1) => {
    const shot = previewShots[previewIndex + offset];
    if (shot) setPreview({ ...shot, context: requestKey });
  };
  const openCapturesInMinute = (recordedAt: string) => {
    const recorded = new Date(recordedAt);
    if (!Number.isFinite(recorded.getTime())) return;
    const timestamp = recorded.toISOString();
    if (reportingDay(recorded, reportingTimeZone) !== selectedDate) return;
    setScreenshotsOpen(true);
    screenshotsSectionRef.current?.scrollIntoView({ block: "start" });
  };
  const totals = metricsForEmployee(employee);
  const appShare = (value: number | null) => value === null || totals.appTotal === null ? "Share unknown" : totals.appTotal === 0 ? "No classified app time" : `${Math.round(value / totals.appTotal * 100)}% of classified app time`;

  return <WorkfolioRecordModal
      pageId={pageId}
      title={employee.name}
      rowId={email || employee.name}
      rowPosition={rowPosition}
      rowCount={rowCount}
      onPreviousRow={onPreviousRow}
      onNextRow={onNextRow}
      onClose={onClose}
      onEscape={() => preview ? setPreview(null) : onClose()}
      headerContent={<div className="flex flex-wrap items-center gap-1" aria-label="Workfolio modal date presets">
        {WORKFOLIO_DATE_PRESETS.map(([id, label]) => <button key={id} type="button" disabled={dateLoading} aria-pressed={datePreset === id} onClick={() => onDatePresetChange(id)} className={`rounded-lg px-3 py-2 text-[11px] font-normal transition-colors disabled:cursor-wait disabled:opacity-60 ${datePreset === id ? "bg-indigo-500/10 text-indigo-600 ring-1 ring-indigo-500/25 dark:text-indigo-300" : "text-dark-text2 hover:bg-dark-bg3"}`}>{label}</button>)}
        {dateLoading && <span role="status" className="ml-2 inline-flex items-center gap-1.5 text-[11px] text-dark-text3"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Updating...</span>}
      </div>}
    >
      {preview && <WorkfolioScreenshotViewer shot={preview} employeeName={employee.name} capturedAt={captureTime(preview.captured_at)} index={previewIndex} count={previewShots.length} onPrevious={() => movePreview(-1)} onNext={() => movePreview(1)} onClose={() => setPreview(null)} />}
      <div className="space-y-5 overflow-y-auto p-5">
        <section aria-label="Selected-period time breakdown" className="space-y-3">
          <h3 className="text-xs font-semibold">Time breakdown · {startDate}{endDate !== startDate ? ` – ${endDate}` : ""}</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">{[{ label: "Tracked time", value: totals.tracked }, { label: "Productive apps", value: totals.productive }, { label: "Unproductive apps", value: totals.unproductive }, { label: "Neutral apps", value: totals.neutral }, { label: "Recorded idle", value: totals.idle }].map(metric => <div key={metric.label} className="rounded-xl border border-dark-border bg-dark-bg px-3 py-3"><p className="text-[10px] text-dark-text3">{metric.label}</p><strong className="mt-1.5 block text-xs font-semibold tabular-nums">{formatDuration(metric.value)}</strong><p className="mt-1 text-[9px] text-dark-text3">{metric.label === "Tracked time" ? "Reported separately from app time" : metric.label === "Recorded idle" ? totals.partial ? "Idle share unknown (partial records)" : idleShareLabel(totals.idle, totals.tracked) : appShare(metric.value)}</p></div>)}</div>
        </section>
        {!!selectedDate && <section className="space-y-3 rounded-xl border border-dark-border p-4">
          <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="flex items-center gap-2 text-xs font-semibold text-dark-text"><AppWindow className="h-4 w-4 text-indigo-500" /> App usage · {displayDate(selectedDate)}</h3><label className="flex items-center gap-2 text-xs text-dark-text3"><span>Day</span><select value={selectedDate} onChange={event => setSelectedDate(event.target.value)} className="rounded-lg border border-dark-border bg-dark-bg px-2.5 py-1.5 text-dark-text">{dates.map(date => <option key={date} value={date}>{displayDate(date)}</option>)}</select></label></div>
          <section aria-label="App record timestamps" className="space-y-2">
            {currentAppsLoad.state === "loading" ? <p role="status" className="flex items-center justify-center gap-2 py-4 text-xs text-dark-text3"><Loader2 className="h-4 w-4 animate-spin" /> Loading app records...</p> : currentAppsLoad.state === "error" ? <div role="alert" className="flex items-center justify-between gap-3 py-3 text-xs text-dark-text3"><span>{currentAppsLoad.message}</span><button type="button" onClick={() => setPeriodRevision(value => value + 1)} className="shrink-0 font-semibold underline">Retry</button></div> : appRecords.length > 0 ? <div className="overflow-hidden rounded-lg border border-dark-border"><div className="max-h-64 overflow-auto"><ColorableTable id="WorkfolioEmployeeDetail-1"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-dark-bg2 text-dark-text3"><tr><th scope="col" className="px-2 py-2.5">Recorded at · UTC</th><th scope="col" className="px-2 py-2.5">Application / website</th><th scope="col" className="px-2 py-2.5">Classification</th><th scope="col" className="px-2 py-2.5">Reported duration</th>{canViewScreenshots && <th scope="col" className="px-2 py-2.5">Capture evidence</th>}</tr></thead><tbody className="divide-y divide-dark-border/50">{appRecords.slice((activeRecordPage - 1) * 25, activeRecordPage * 25).map((record, index) => {
              const classification = appClassification(record.cls);
              const timestamp = record.recorded_at && Number.isFinite(Date.parse(record.recorded_at)) ? new Date(record.recorded_at).toISOString() : null;
              return <tr className="h-10" key={record.record_id || `${record.recorded_at}:${index}`}><td className="whitespace-nowrap px-2 py-2 text-dark-text3" title={timestamp || undefined}>{timestamp ? captureTime(timestamp) : "Timestamp unavailable"}</td><td className="max-w-60 break-words px-2 py-2 text-dark-text">{record.app || "Unknown application"}</td><td className="px-2 py-2"><span className={`inline-flex rounded-md px-2 py-1 text-[10px] font-medium ${CLASS_TONE[classification]}`}>{classification}</span></td><td className="whitespace-nowrap px-2 py-2 tabular-nums">{formatDuration(record.durMin)}</td>{canViewScreenshots && <td className="px-2 py-2">{timestamp && reportingDay(new Date(timestamp), reportingTimeZone) === selectedDate ? <button type="button" onClick={() => openCapturesInMinute(timestamp)} className="text-left text-[10px] font-medium text-indigo-600 underline dark:text-indigo-300">Captures in recorded minute</button> : <span className="text-[10px] text-dark-text3">Time match unavailable</span>}</td>}</tr>;
            })}</tbody></table></ColorableTable></div><ProductTablePagination page={activeRecordPage} totalPages={recordPages} pageSize={25} totalCount={appRecords.length} noun="app records" onPageChange={setRecordPage} /></div> : <p className="text-xs text-dark-text3">No app-record timestamp points were returned for this day.</p>}
          </section>
        </section>}
        {canViewScreenshots && !!selectedDate && <section ref={screenshotsSectionRef} className="space-y-3 rounded-xl border border-dark-border p-4">
          <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="flex items-center gap-2 text-xs font-semibold text-dark-text"><Camera className="h-4 w-4 text-indigo-500" /> Screenshots · {displayDate(selectedDate)}</h3>{email && <button type="button" onClick={() => setScreenshotsOpen(value => !value)} className="rounded-lg border border-dark-border bg-dark-bg px-3 py-1.5 text-xs font-medium text-dark-text2 hover:bg-dark-bg3">{screenshotsOpen ? "Hide screenshots" : "View screenshots"}</button>}</div>
          {!email ? <p className="text-xs text-dark-text3">Employee email is missing; screenshots cannot be requested.</p> : screenshotsOpen ? <EmployeeScreenshots pageId={pageId} key={`${email}:${selectedDate}`} email={email} date={selectedDate} onPreview={openPreview} onShotsChange={shots => { setPreviewShots(shots || []); setPreview(current => { if (!current || current.context !== requestKey) return current; if (shots === null) return null; const updated = shots.find(shot => sameShot(current, shot)); return updated ? { ...current, ...updated } : current; }); }} /> : <p className="text-xs text-dark-text3">Open to load the available captures for this employee and day.</p>}
        </section>}
      </div>
    </WorkfolioRecordModal>;
}
