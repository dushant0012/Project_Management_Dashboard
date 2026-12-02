import { useEffect, useState } from "react";
import { Camera } from "lucide-react";
import { api } from "../../lib/api";

type Classification = "productive" | "unproductive" | "idle" | "unclear";

interface ScreenshotVerdict {
  id: number;
  filename: string;
  analyzed_at: string;
  classification: Classification;
  app: string;
  reason: string;
  image_url: string;
}

interface ScreenshotReport {
  hour: string;
  hours: string[];
  counts: Record<Classification, number>;
  screenshots: ScreenshotVerdict[];
  empty: boolean;
}

const COUNT_LABELS: { key: Classification; label: string; tone: string }[] = [
  { key: "productive", label: "Productive", tone: "border-indigo-500/30 bg-indigo-500/10 text-indigo-200" },
  { key: "unproductive", label: "Unproductive", tone: "border-rose-500/30 bg-rose-500/10 text-rose-200" },
  { key: "idle", label: "Idle", tone: "border-amber-500/30 bg-amber-500/10 text-amber-200" },
  { key: "unclear", label: "Unclear", tone: "border-dark-border bg-dark-bg text-dark-text2" },
];

const BADGE: Record<Classification, string> = {
  productive: "border-indigo-300/80 bg-indigo-50/90 text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/20 dark:text-indigo-200",
  unproductive: "border-rose-300/80 bg-rose-50/90 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/20 dark:text-rose-200",
  idle: "border-amber-300/80 bg-amber-50/90 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-200",
  unclear: "border-slate-200 bg-slate-50 text-slate-500 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text3",
};

function formatHour(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return `${parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  })} UTC`;
}

export default function WorkfolioScreenshots() {
  const [selectedHour, setSelectedHour] = useState<string | undefined>(undefined);
  const [report, setReport] = useState<ScreenshotReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.workfolio.getScreenshotVerdicts(selectedHour)
      .then((result) => {
        if (cancelled) return;
        setReport(result);
        setError(null);
      })
      .catch((reason: { detail?: string }) => {
        if (!cancelled) setError(reason?.detail || "Unable to load screenshot analysis.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedHour]);

  return (
    <section className="rounded-2xl border border-dark-border bg-dark-bg2 shadow-lg p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-dark-text flex items-center gap-2">
            <Camera className="w-4 h-4 text-indigo-400" />
            Screenshots
          </h2>
          <p className="mt-1 text-[11px] text-dark-text3">
            Viktor classifies new inbox screenshots once an hour. Sheet totals above stay on the Google Sheet.
          </p>
        </div>
        {report && (
          <div className="flex flex-wrap items-center gap-1.5">
            {COUNT_LABELS.map(({ key, label, tone }) => (
              <span key={key} className={`px-2.5 py-1 rounded-lg border text-[10px] font-semibold ${tone}`}>
                {label} {report.counts[key] || 0}
              </span>
            ))}
          </div>
        )}
      </div>

      {report && report.hours.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {report.hours.map((hour) => {
            const selected = hour === report.hour;
            return (
              <button
                key={hour}
                type="button"
                onClick={() => setSelectedHour(hour)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold border shrink-0 transition-all ${
                  selected
                    ? "border-indigo-500 bg-indigo-600 text-white"
                    : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text2"
                }`}
              >
                {formatHour(hour)}
              </button>
            );
          })}
        </div>
      )}

      {loading && !report ? (
        <p className="text-xs text-dark-text3">Loading screenshot analysis…</p>
      ) : error ? (
        <p className="text-xs text-rose-300">{error}</p>
      ) : report?.empty ? (
        <p className="text-xs text-dark-text3">No new screenshots this hour.</p>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
          {report?.screenshots.map((shot) => (
            <figure key={shot.id} className="rounded-xl border border-dark-border bg-dark-bg overflow-hidden">
              <img
                src={shot.image_url}
                alt={`${shot.classification} screenshot${shot.app ? ` in ${shot.app}` : ""}`}
                className="aspect-video w-full object-cover bg-dark-bg3"
              />
              <figcaption className="p-2 space-y-1">
                <span className={`inline-flex px-2 py-0.5 rounded text-[10px] font-semibold border ${BADGE[shot.classification] || BADGE.unclear}`}>
                  {shot.classification}
                </span>
                {shot.app && <p className="text-[11px] font-semibold text-dark-text truncate">{shot.app}</p>}
                {shot.reason && <p className="text-[10px] text-dark-text3 leading-snug">{shot.reason}</p>}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </section>
  );
}
