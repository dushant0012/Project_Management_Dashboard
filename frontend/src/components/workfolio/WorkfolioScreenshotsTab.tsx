import { useTeamSearch, teamMatchesSearch } from "../teamAutomationFilters";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Calendar, Camera, ChevronLeft, ChevronRight, Power, Settings2, User, X } from "lucide-react";
import { api } from "../../lib/api";
import WorkfolioRulesModal from "./WorkfolioRulesModal";

type DirectoryEmployee = { name: string; email: string };
type Shot = { email: string; image_url: string; app_title: string; captured_at: string | null };
type UnproductiveShot = { id: number; captured_at: string | null; app: string; reason: string; image_url: string };

function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function formatCaptured(value: string | null): string {
  if (!value) return "Time unavailable";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Time unavailable";
  return parsed.toLocaleString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    day: "numeric",
  });
}

function UnproductiveSlide({
  shot,
  onOpen,
}: {
  shot: UnproductiveShot;
  onOpen: (imageUrl: string) => void;
}) {
  const cardRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);

  useEffect(() => {
    const card = cardRef.current;
    if (!card || !("IntersectionObserver" in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "240px" });
    observer.observe(card);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let current = true;
    let objectUrl = "";
    setImageUrl(null);
    setImageError(null);
    api.workfolio.getUnproductiveImage(shot.id)
      .then((blob) => {
        const nextUrl = URL.createObjectURL(blob);
        if (!current) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        objectUrl = nextUrl;
        setImageUrl(nextUrl);
      })
      .catch((err: any) => {
        if (current) setImageError(err?.message || "Unable to load screenshot.");
      });
    return () => {
      current = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [shot.id, visible]);

  return (
    <button
      ref={cardRef}
      type="button"
      onClick={() => imageUrl && onOpen(imageUrl)}
      aria-label={`Open screenshot from ${formatCaptured(shot.captured_at)}`}
      className="group w-[280px] shrink-0 snap-start overflow-hidden rounded-xl border border-dark-border bg-dark-bg text-left transition hover:-translate-y-0.5 hover:border-rose-400/40 hover:shadow-lg sm:w-[320px]"
    >
      <div className="flex aspect-video items-center justify-center overflow-hidden bg-dark-bg3">
        {!imageUrl && !imageError && <span className="text-xs text-dark-text3">Loading screenshot...</span>}
        {imageError && <span className="px-4 text-center text-xs text-rose-300">{imageError}</span>}
        {imageUrl && (
          <img src={imageUrl} alt="Unproductive employee activity" className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.02]" />
        )}
      </div>
      <div className="space-y-2 p-3">
        <div>
          <p className="truncate text-xs font-semibold text-dark-text">{shot.app || "Unknown application"}</p>
          <p className="mt-0.5 text-[11px] text-dark-text3">{formatCaptured(shot.captured_at)}</p>
        </div>
        <div className="border-t border-dark-border pt-2">
          <p className="text-[9px] font-bold uppercase tracking-wider text-rose-400">Viktor summary</p>
          <p className="mt-1 h-8 overflow-hidden text-xs leading-4 text-dark-text2">{shot.reason || "This screenshot was classified as unrelated to work."}</p>
        </div>
      </div>
    </button>
  );
}

export default function WorkfolioScreenshotsTab({ isAdmin = false }: { isAdmin?: boolean }) {
  const { search: teamSearch } = useTeamSearch();
  const [employees, setEmployees] = useState<DirectoryEmployee[]>([]);
  const [directoryLimitation, setDirectoryLimitation] = useState<string | null>(null);
  const [directoryReady, setDirectoryReady] = useState(false);
  const [email, setEmail] = useState("");
  const [date, setDate] = useState(todayIso);
  const [shots, setShots] = useState<Shot[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [limitation, setLimitation] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const [alerts, setAlerts] = useState<UnproductiveShot[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [scanStartedAt, setScanStartedAt] = useState<string | null>(null);
  const [lastScanAt, setLastScanAt] = useState<string | null>(null);
  const [alertOpen, setAlertOpen] = useState(false);
  const [alertIndex, setAlertIndex] = useState(0);
  const [alertPreviewUrl, setAlertPreviewUrl] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [monitoring, setMonitoring] = useState<{ enabled: boolean; activated_at: string | null; last_poll_at: string | null } | null>(null);
  const [monitoringSaving, setMonitoringSaving] = useState(false);
  const [monitoringError, setMonitoringError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const alertRequestRef = useRef(0);
  const alertCarouselRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    api.workfolio.getScreenshotMonitoring()
      .then((state) => {
        if (current) setMonitoring(state);
      })
      .catch((err: any) => {
        if (current) setMonitoringError(err?.message || err?.detail || "Unable to load monitoring status.");
      });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    api.workfolio.getDirectory()
      .then((res) => {
        if (!current) return;
        const rows = res.employees || [];
        setEmployees(rows);
        setDirectoryLimitation(res.available ? null : res.limitation);
        setEmail((currentEmail) => currentEmail || rows.find((row) => row.email)?.email || rows[0]?.email || "");
      })
      .catch((err: { detail?: string }) => {
        if (current) setDirectoryLimitation(err?.detail || "Unable to load the Workfolio employee list.");
      })
      .finally(() => {
        if (current) setDirectoryReady(true);
      });
    return () => { current = false; };
  }, []);

  const load = useCallback(async (offset: number, append: boolean) => {
    if (!email || directoryLimitation) return;
    const requestId = append ? requestRef.current : ++requestRef.current;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await api.workfolio.getScreenshots(email, date, offset, 24);
      if (requestRef.current !== requestId) return;
      const page = res.screenshots || [];
      setShots((current) => append ? [...current, ...page.filter((shot) => !current.some((existing) => existing.image_url === shot.image_url && existing.captured_at === shot.captured_at))] : page);
      setNextOffset(res.next_offset);
      setHasMore(Boolean(res.has_more && res.next_offset != null));
      setLimitation(res.available ? null : res.limitation);
    } catch (err: any) {
      if (requestRef.current !== requestId) return;
      if (!append) setShots([]);
      setHasMore(false);
      setError(err?.detail || "Unable to load Workfolio screenshots.");
    } finally {
      if (requestRef.current === requestId) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [date, directoryLimitation, email]);

  const loadAlerts = useCallback(async () => {
    if (!email || directoryLimitation) return;
    const requestId = ++alertRequestRef.current;
    setAlertsLoading(true);
    setAlertsError(null);
    try {
      const res = await api.workfolio.getUnproductive(email, date);
      if (alertRequestRef.current !== requestId) return;
      setAlerts(res.results || []);
      setScanStartedAt(res.scan_started_at);
      setLastScanAt(res.last_scan_at);
      setAlertIndex((current) => Math.min(current, Math.max(0, (res.results || []).length - 1)));
      if (!res.results?.length) {
        setAlertOpen(false);
        setAlertPreviewUrl(null);
      }
    } catch (err: any) {
      if (alertRequestRef.current === requestId) {
        setAlerts([]);
        setAlertOpen(false);
        setAlertPreviewUrl(null);
        setAlertsError(err?.message || err?.detail || "Unable to load productivity alerts.");
      }
    } finally {
      if (alertRequestRef.current === requestId) setAlertsLoading(false);
    }
  }, [date, directoryLimitation, email]);

  useEffect(() => {
    if (!directoryReady || directoryLimitation || !email) return;
    setShots([]);
    setActiveIndex(null);
    void load(0, false);
  }, [directoryReady, directoryLimitation, email, date, load]);

  useEffect(() => {
    if (!directoryReady || directoryLimitation || !email) return;
    setAlertOpen(false);
    setAlertPreviewUrl(null);
    setAlertIndex(0);
    setAlerts([]);
    setAlertsError(null);
    void loadAlerts();
    if (!monitoring?.enabled) return;
    const timer = window.setInterval(() => void loadAlerts(), 60_000);
    return () => window.clearInterval(timer);
  }, [directoryReady, directoryLimitation, email, date, loadAlerts, monitoring?.enabled]);

  const active = activeIndex != null ? shots[activeIndex] : null;
  const activeAlert = alertPreviewUrl ? alerts[alertIndex] : null;
  const selectedBeforeMonitoring = Boolean(scanStartedAt && date < scanStartedAt.slice(0, 10));
  const selectedName = useMemo(
    () => employees.find((person) => person.email === email)?.name || email || "Employee",
    [employees, email],
  );

  useEffect(() => {
    if (activeIndex == null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActiveIndex(null);
      if (event.key === "ArrowLeft") setActiveIndex((index) => index != null && index > 0 ? index - 1 : index);
      if (event.key === "ArrowRight") setActiveIndex((index) => index != null && index < shots.length - 1 ? index + 1 : index);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeIndex, shots.length]);

  useEffect(() => {
    if (!alertOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (alertPreviewUrl) setAlertPreviewUrl(null);
      else setAlertOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [alertOpen, alertPreviewUrl]);

  const blocker = directoryLimitation || (!email && directoryReady ? "No Workfolio employee is available for your account." : null);

  const toggleMonitoring = async () => {
    if (!monitoring || monitoringSaving) return;
    setMonitoringSaving(true);
    setMonitoringError(null);
    try {
      setMonitoring(await api.workfolio.setScreenshotMonitoring(!monitoring.enabled));
    } catch (err: any) {
      setMonitoringError(err?.message || err?.detail || "Unable to update monitoring.");
    } finally {
      setMonitoringSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-dark-border bg-dark-bg2 p-4">
        <label className="min-w-[220px] flex-1 space-y-1.5">
          <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3">
            <User className="h-3 w-3" /> Employee
          </span>
          <select
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={!employees.some((person) => person.email)}
            className="w-full rounded-xl border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text focus:border-sky-500 focus:outline-none disabled:opacity-60"
          >
            {!employees.length && <option value="">No employees</option>}
            {employees.filter(person => teamMatchesSearch(teamSearch, person.name, person.email)).map((person) => (
              <option key={`${person.email}-${person.name}`} value={person.email}>
                {person.name}{person.email ? ` · ${person.email}` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3">
            <Calendar className="h-3 w-3" /> Date
          </span>
          <input
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className="rounded-xl border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text focus:border-sky-500 focus:outline-none"
          />
        </label>
        {!blocker && directoryReady && email && (
          <div className="w-full space-y-1.5 sm:w-[160px]">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3">
              <AlertTriangle className="h-3 w-3" /> Alert
            </span>
            {alertsLoading && alerts.length === 0 ? (
              <div className="flex h-[34px] items-center rounded-xl border border-dark-border bg-dark-bg px-3 text-xs text-dark-text3">
                Checking...
              </div>
            ) : alertsError ? (
              <div title={alertsError} className="flex h-[34px] items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 text-xs font-medium text-amber-100">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> Unavailable
              </div>
            ) : selectedBeforeMonitoring && alerts.length === 0 ? (
              <div title={`Monitoring started ${formatCaptured(scanStartedAt)}`} className="flex h-[34px] items-center rounded-xl border border-sky-500/25 bg-sky-500/10 px-3 text-xs font-medium text-sky-200">
                Not analyzed
              </div>
            ) : !lastScanAt && alerts.length === 0 ? (
              <div className="flex h-[34px] items-center rounded-xl border border-sky-500/25 bg-sky-500/10 px-3 text-xs font-medium text-sky-200">
                Waiting for scan
              </div>
            ) : alerts.length > 0 ? (
              <button
                type="button"
                onClick={() => { setAlertIndex(0); setAlertPreviewUrl(null); setAlertOpen(true); }}
                className="group flex h-[34px] w-full items-center justify-between gap-2 rounded-xl border border-rose-400/40 bg-gradient-to-r from-rose-500/15 to-rose-500/5 px-2.5 text-left text-xs font-semibold text-rose-200 shadow-sm shadow-rose-950/10 transition hover:border-rose-400/60 hover:from-rose-500/20 hover:to-rose-500/10 focus:outline-none focus:ring-2 focus:ring-rose-500/30"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-rose-500/15">
                    <AlertTriangle className="h-3 w-3" />
                  </span>
                  <span>{alerts.length} alert{alerts.length === 1 ? "" : "s"}</span>
                </span>
                <span className="text-[11px] text-rose-300 transition group-hover:text-rose-200">Review</span>
              </button>
            ) : (
              <div className="flex h-[34px] items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-200">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> No alerts
              </div>
            )}
          </div>
        )}
        {isAdmin && directoryReady && email && (
          <div className="w-full space-y-1.5 sm:w-[112px]">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3">
              <Settings2 className="h-3 w-3" /> Rules
            </span>
            <button
              type="button"
              onClick={() => setRulesOpen(true)}
              className="flex h-[34px] w-full items-center justify-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 text-xs font-semibold text-sky-200 transition hover:border-sky-400/50 hover:bg-sky-500/15"
            >
              <Settings2 className="h-3.5 w-3.5" /> Manage
            </button>
          </div>
        )}
        {isAdmin && (
          <div className="w-full space-y-1.5 sm:w-[116px]">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3">
              <Power className="h-3 w-3" /> Viktor Analysis
            </span>
            <button
              type="button"
              onClick={() => void toggleMonitoring()}
              disabled={!monitoring || monitoringSaving}
              title="Controls screenshot analysis for every employee"
              className={`flex h-[34px] w-full items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-60 ${
                monitoring?.enabled
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/15"
                  : "border-dark-border bg-dark-bg text-dark-text2 hover:border-dark-border2"
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${monitoring?.enabled ? "bg-emerald-400" : "bg-dark-text3"}`} />
              {monitoringSaving ? "Saving..." : monitoring?.enabled ? "On" : monitoring ? "Off" : "Loading..."}
            </button>
          </div>
        )}
      </div>

      {monitoringError && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{monitoringError}</p>
        </div>
      )}
      {blocker && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <p>{blocker}</p>
        </div>
      )}
      {error && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{error}</p>
        </div>
      )}
      {limitation && !blocker && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
          <Camera className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <p>{limitation}</p>
        </div>
      )}

      {!blocker && (!directoryReady || loading) && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index} className="aspect-video animate-pulse rounded-xl border border-dark-border bg-dark-bg3/70" />
          ))}
        </div>
      )}

      {!blocker && directoryReady && !loading && !limitation && shots.length === 0 && !error && (
        <div className="rounded-2xl border border-dark-border bg-dark-bg2 px-6 py-12 text-center">
          <Camera className="mx-auto mb-3 h-8 w-8 text-dark-text3" />
          <p className="text-sm font-medium text-dark-text">No screenshots for {selectedName} on this date.</p>
          <p className="mt-1 text-xs text-dark-text3">Workfolio did not return any images for the selected employee and day.</p>
        </div>
      )}

      {!blocker && !loading && shots.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {shots.map((shot, index) => (
              <button
                key={`${shot.image_url}-${shot.captured_at}-${index}`}
                type="button"
                onClick={() => setActiveIndex(index)}
                className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 text-left transition hover:border-sky-500/40"
              >
                {broken[shot.image_url] ? (
                  <div className="flex aspect-video items-center justify-center px-3 text-center text-[11px] text-dark-text3">Image unavailable</div>
                ) : (
                  <img
                    src={shot.image_url}
                    alt={shot.app_title || "Workfolio screenshot"}
                    loading="lazy"
                    className="aspect-video w-full object-cover"
                    onError={() => setBroken((current) => ({ ...current, [shot.image_url]: true }))}
                  />
                )}
                <div className="space-y-0.5 px-3 py-2">
                  <p className="truncate text-xs font-medium text-dark-text">{shot.app_title || "Untitled window"}</p>
                  <p className="text-[10px] text-dark-text3">{formatCaptured(shot.captured_at)}</p>
                </div>
              </button>
            ))}
          </div>
          {hasMore && (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingMore || nextOffset == null}
                onClick={() => nextOffset != null && void load(nextOffset, true)}
                className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-2 text-xs font-semibold text-sky-200 disabled:opacity-50"
              >
                {loadingMore ? "Loading..." : "Load more"}
              </button>
            </div>
          )}
        </>
      )}

      {active && activeIndex != null && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 p-4"
          onClick={() => setActiveIndex(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Workfolio screenshot"
        >
          <div className="relative max-h-[92vh] w-full max-w-5xl" onClick={(event) => event.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between gap-3 text-white">
              <div>
                <p className="text-sm font-semibold">{active.app_title || "Untitled window"}</p>
                <p className="text-xs text-white/70">{selectedName} · {formatCaptured(active.captured_at)} · {activeIndex + 1} of {shots.length}</p>
              </div>
              <button type="button" onClick={() => setActiveIndex(null)} className="rounded-lg border border-white/20 p-1.5" aria-label="Close screenshot">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={activeIndex === 0}
                onClick={() => setActiveIndex((index) => index != null ? Math.max(0, index - 1) : index)}
                className="rounded-xl border border-white/20 p-2 text-white disabled:opacity-30"
                aria-label="Previous screenshot"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              {broken[active.image_url] ? (
                <div className="flex h-[70vh] flex-1 items-center justify-center rounded-xl border border-white/10 text-sm text-white/70">Image unavailable</div>
              ) : (
                <img
                  src={active.image_url}
                  alt={active.app_title || "Workfolio screenshot"}
                  className="max-h-[78vh] flex-1 rounded-xl object-contain"
                  onError={() => setBroken((current) => ({ ...current, [active.image_url]: true }))}
                />
              )}
              <button
                type="button"
                disabled={activeIndex >= shots.length - 1}
                onClick={() => setActiveIndex((index) => index != null ? Math.min(shots.length - 1, index + 1) : index)}
                className="rounded-xl border border-white/20 p-2 text-white disabled:opacity-30"
                aria-label="Next screenshot"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {alertOpen && alerts.length > 0 && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 backdrop-blur-md"
          onClick={() => { setAlertPreviewUrl(null); setAlertOpen(false); }}
          role="dialog"
          aria-modal="true"
          aria-label="Unproductive screenshot carousel"
        >
          <div className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-dark-border2 bg-dark-bg2 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
              <div>
                <div className="mb-1 flex items-center gap-2">
                  <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-300">Unproductive</span>
                  <span className="text-xs text-dark-text3">{alerts.length} screenshot{alerts.length === 1 ? "" : "s"}</span>
                </div>
                <p className="text-sm font-semibold text-dark-text">{selectedName}</p>
                <p className="text-xs text-dark-text3">Select an image to open the full preview.</p>
              </div>
              <button type="button" onClick={() => { setAlertPreviewUrl(null); setAlertOpen(false); }} className="rounded-lg border border-dark-border p-1.5 text-dark-text2 transition hover:text-dark-text" aria-label="Close alerts">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5">
              <div className="relative">
                {alerts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => alertCarouselRef.current?.scrollBy({ left: -640, behavior: "smooth" })}
                    className="absolute left-2 top-1/2 z-10 -translate-y-1/2 rounded-full border border-dark-border bg-dark-bg2/95 p-2 text-dark-text2 shadow-lg transition hover:text-dark-text"
                    aria-label="Scroll alerts left"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                )}
                <div ref={alertCarouselRef} className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-2">
                  {alerts.map((shot, index) => (
                    <UnproductiveSlide
                      key={shot.id}
                      shot={shot}
                      onOpen={(imageUrl) => {
                        setAlertIndex(index);
                        setAlertPreviewUrl(imageUrl);
                      }}
                    />
                  ))}
                </div>
                {alerts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => alertCarouselRef.current?.scrollBy({ left: 640, behavior: "smooth" })}
                    className="absolute right-2 top-1/2 z-10 -translate-y-1/2 rounded-full border border-dark-border bg-dark-bg2/95 p-2 text-dark-text2 shadow-lg transition hover:text-dark-text"
                    aria-label="Scroll alerts right"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeAlert && alertPreviewUrl && (
        <div
          className="fixed inset-0 z-[10001] flex items-center justify-center p-4 backdrop-blur-md"
          onClick={() => setAlertPreviewUrl(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Unproductive screenshot preview"
        >
          <div className="max-h-[84vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-dark-border2 bg-dark-bg2 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-4 border-b border-dark-border px-4 py-3">
              <div>
                <div className="mb-1 flex items-center gap-2">
                  <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-300">Unproductive</span>
                  <span className="text-xs text-dark-text3">{alertIndex + 1} of {alerts.length}</span>
                </div>
                <p className="text-sm font-semibold text-dark-text">{selectedName}</p>
                <p className="text-xs text-dark-text3">{formatCaptured(activeAlert.captured_at)}{activeAlert.app ? ` · ${activeAlert.app}` : ""}</p>
              </div>
              <button type="button" onClick={() => setAlertPreviewUrl(null)} className="rounded-lg border border-dark-border p-1.5 text-dark-text2 transition hover:text-dark-text" aria-label="Close preview">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4">
              <div className="flex min-h-[280px] items-center justify-center overflow-hidden rounded-xl border border-dark-border">
                <img src={alertPreviewUrl} alt="Unproductive employee activity" className="max-h-[50vh] w-full object-contain" />
              </div>
              <div className="mt-3 rounded-xl border border-rose-400/30 bg-rose-500/5 px-3 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-rose-300">Viktor summary</p>
                <p className="mt-1 text-sm text-dark-text">{activeAlert.reason || "This screenshot was classified as unrelated to work."}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {rulesOpen && (
        <WorkfolioRulesModal
          email={email}
          employeeName={selectedName}
          onClose={() => setRulesOpen(false)}
        />
      )}
    </div>
  );
}
