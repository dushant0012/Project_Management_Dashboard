import { PopupHeader } from "../ui/PopupHeader";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronDown, ExternalLink, GripHorizontal, Link2, Maximize2, Milestone, Plus, StickyNote, X } from "lucide-react";

export type JourneyLink = { url: string; label?: string };
export type JourneyEdit = { status?: string; date?: string; note?: string; links?: JourneyLink[] };

/* Phases the team actually types. Offered as suggestions, not a closed list,
   so nobody is locked out of a phrase we did not predict. Rendered ourselves
   because a native <datalist> popup cannot be themed — the browser paints it
   from the OS, which is why it came out black on a light panel. */
export const JOURNEY_STATUSES = [
  "Not started", "Working on it", "Design concept", "Awaiting sample",
  "Pending approval", "Approved", "In production", "Shipped", "Completed", "Blocked",
];

/* What a pasted URL points at, so the chip can say so. Host first, extension
   second — a Drive link has no extension, an S3 .mp4 has no known host. */
export function journeyLinkKind(url: string): { label: string; tone: string; image: boolean } {
  const u = url.toLowerCase();
  if (u.includes("drive.google.com") || u.includes("docs.google.com"))
    return { label: "Drive", tone: "text-amber-700 dark:text-amber-300", image: false };
  if (u.includes("dropbox.com")) return { label: "Dropbox", tone: "text-sky-700 dark:text-sky-300", image: false };
  if (u.includes("figma.com")) return { label: "Figma", tone: "text-fuchsia-700 dark:text-fuchsia-300", image: false };
  if (/\.(mp4|mov|webm|m4v)(\?|#|$)/.test(u)) return { label: "Video", tone: "text-rose-700 dark:text-rose-300", image: false };
  if (/\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/.test(u))
    return { label: "Image", tone: "text-emerald-700 dark:text-emerald-300", image: true };
  return { label: "Link", tone: "text-indigo-700 dark:text-indigo-300", image: false };
}

/** A link chip. An image link previews on hover, portalled to <body> so the
    modal's own scroll container cannot clip the thumbnail. */
export function JourneyLinkChip({ link, onRemove }: { link: JourneyLink; onRemove?: () => void }) {
  const kind = journeyLinkKind(link.url);
  const [preview, setPreview] = useState<{ x: number; y: number } | null>(null);
  const [broken, setBroken] = useState(false);

  return (
    <span
      className="inline-flex max-w-full items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 dark:border-dark-border2 dark:bg-dark-bg2"
      onMouseEnter={(e) => {
        if (!kind.image || broken) return;
        const r = e.currentTarget.getBoundingClientRect();
        setPreview({ x: Math.min(r.left, window.innerWidth - 220), y: r.bottom + 6 });
      }}
      onMouseLeave={() => setPreview(null)}
    >
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        title={link.url}
        onClick={(e) => e.stopPropagation()}
        className={`inline-flex items-center gap-1 text-[9px] font-black ${kind.tone}`}
      >
        <Link2 className="h-2.5 w-2.5 shrink-0" />
        <span className="max-w-[70px] truncate">{link.label || kind.label}</span>
      </a>
      {onRemove && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          aria-label={`Remove ${kind.label} link`}
          className="text-slate-300 transition-colors hover:text-rose-500 dark:text-dark-text3"
        >
          <X className="h-2.5 w-2.5" />
        </button>
      )}
      {preview && createPortal(
        <div
          style={{ left: preview.x, top: preview.y }}
          className="pointer-events-none fixed z-[130] overflow-hidden rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-dark-border2 dark:bg-dark-bg2"
        >
          <img
            src={link.url}
            alt=""
            onError={() => { setBroken(true); setPreview(null); }}
            className="max-h-[150px] max-w-[200px] rounded-md object-cover"
          />
        </div>,
        document.body,
      )}
    </span>
  );
}

type Props = {
  title: string;
  subtitle?: string;
  value: JourneyEdit;
  onChange: (patch: Partial<JourneyEdit>) => void;
  onClose: () => void;
};

/* Same floating-panel shape as PromptSystemPanel: portalled to <body>, dragged
   by its header, Escape to close. The stage cards stay clean because every
   field lives in here instead of on the tile. */
export function JourneyStagePanel({ title, subtitle, value, onChange, onClose }: Props) {
  const [pos, setPos] = useState(() => ({
    x: Math.max(16, window.innerWidth / 2 - 170),
    y: Math.max(16, window.innerHeight / 2 - 220),
  }));
  const [draftLink, setDraftLink] = useState("");
  const [statusOpen, setStatusOpen] = useState(false);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const links = value.links ?? [];

  const startDrag = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, a, input, textarea, select, [role=menu]")) return;
    e.preventDefault();
    drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!drag.current) return;
      setPos({
        x: Math.min(window.innerWidth - 120, Math.max(0, e.clientX - drag.current.dx)),
        y: Math.min(window.innerHeight - 44, Math.max(0, e.clientY - drag.current.dy)),
      });
    };
    const onUp = () => { drag.current = null; };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const addLink = () => {
    const url = draftLink.trim();
    if (!url) return;
    onChange({ links: [...links, { url }] });
    setDraftLink("");
  };

  const label = "mb-1 block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-dark-text3";
  const field = "w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 outline-none transition-colors placeholder:font-medium placeholder:text-slate-400 focus:border-indigo-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent";

  return createPortal(
    <>
      <div className="fixed inset-0 z-[119]" onClick={onClose} />
      <div
        style={{ left: pos.x, top: pos.y }}
        className="fixed z-[120] w-[340px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-dark-border2 dark:bg-dark-bg2"
        role="dialog"
        aria-label={`${title} stage`}
      >
      <div onMouseDown={startDrag} className="cursor-grab"><PopupHeader crumbs="Designer" kind={<span className="tm-pillbtn"><Milestone size={14} /></span>} title={<h2 className="tm-ttl">{title}</h2>} subtitle={subtitle} review={{ kind: "journey_stage", label: "Designer details" }} actions={<><GripHorizontal size={14} /><button
            type="button"
            onClick={onClose}
            title="Close stage"
            className="grid h-6 w-6 shrink-0 place-items-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"
          >
            <X className="h-3.5 w-3.5" />
          </button></>} /></div>

      <div className="max-h-[52vh] space-y-2.5 overflow-y-auto p-3">
          <div>
            <span className={label}>Status</span>
            <input
              value={value.status ?? ""}
              onChange={(e) => onChange({ status: e.target.value })}
              onFocus={() => setStatusOpen(true)}
              /* A click on a suggestion must land before the list closes. */
              onBlur={() => window.setTimeout(() => setStatusOpen(false), 120)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") setStatusOpen(false); }}
              placeholder="Working on it…"
              role="combobox"
              aria-expanded={statusOpen}
              aria-controls="journey-status-list"
              className={field}
            />
            {statusOpen && (
              <ul
                id="journey-status-list"
                className="mt-1 max-h-32 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg dark:border-dark-border2 dark:bg-dark-bg3"
              >
                {JOURNEY_STATUSES.filter((o) =>
                  !value.status || o.toLowerCase().includes((value.status || "").toLowerCase()),
                ).map((o) => (
                  <li key={o}>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { onChange({ status: o }); setStatusOpen(false); }}
                      className={`w-full rounded-md px-2 py-1 text-left text-[11px] font-semibold transition-colors ${
                        value.status === o
                          ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-100"
                          : "text-slate-700 hover:bg-slate-100 dark:text-dark-text2 dark:hover:bg-dark-bg2"
                      }`}
                    >
                      {o}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <label className="block">
            <span className={label}>
              <CalendarDays className="mr-1 inline h-3 w-3 align-[-2px]" />
              Stage date
            </span>
            <input
              type="date"
              value={value.date ?? ""}
              onChange={(e) => onChange({ date: e.target.value })}
              className={field}
            />
          </label>

          <label className="block">
            <span className={label}>Notes</span>
            <textarea
              rows={3}
              value={value.note ?? ""}
              onChange={(e) => onChange({ note: e.target.value })}
              placeholder="Enter stage notes or feedback…"
              className={`${field} resize-y leading-relaxed`}
            />
          </label>

          <div>
            <span className={label}>Reference / media</span>
            {links.length > 0 && (
              <div className="mb-1.5 space-y-1">
                {links.map((link, i) => (
                  <div key={`${link.url}-${i}`} className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 dark:border-dark-border2 dark:bg-dark-bg3">
                    <JourneyLinkChip link={link} />
                    <span className="min-w-0 flex-1 truncate text-[10px] text-slate-500 dark:text-dark-text3" title={link.url}>
                      {link.url.replace(/^https?:\/\/(www\.)?/, "")}
                    </span>
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open in a new tab"
                      className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-bold text-indigo-600 transition-colors hover:bg-indigo-50 dark:text-dark-accent dark:hover:bg-indigo-500/10"
                    >
                      Open <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => onChange({ links: links.filter((_, x) => x !== i) })}
                      aria-label="Remove link"
                      className="shrink-0 text-slate-400 transition-colors hover:text-rose-500 dark:text-dark-text3"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <input
                type="url"
                value={draftLink}
                onChange={(e) => setDraftLink(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink(); } }}
                placeholder="Paste reference doc / Drive / image / video link…"
                className={field}
              />
              <button
                type="button"
                onClick={addLink}
                disabled={!draftLink.trim()}
                aria-label="Add link"
                className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-indigo-600 text-white transition-opacity disabled:opacity-40 dark:bg-dark-accent"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}

/* The work-order header's chip (WorkOrderDetail.tsx), so the journey reads as
   the same product. Day and month only — the year is noise on a card that is
   always about the order in front of you. */
const PILL = "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold";
export const JOURNEY_PILL_INDIGO = `${PILL} border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-400/35 dark:bg-indigo-500/20 dark:text-indigo-100`;
export const JOURNEY_PILL_EMERALD = `${PILL} border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-500/20 dark:text-emerald-100`;

/** "Aug 11" from an ISO date, or "" when there is nothing real to show. */
export function shortDate(raw: string | undefined): string {
  if (!raw) return "";
  const d = new Date(`${raw.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

type CardProps = {
  label: string;
  value: string;
  isDate: boolean;
  progress: number;
  edit: JourneyEdit;
  onChange: (patch: Partial<JourneyEdit>) => void;
  onOpen: () => void;
};

/* One fixed vertical order in every card — status, date, note, links — so the
   six read as a row rather than six different shapes. Each field owns its own
   slot and renders only its own value: a note must never appear in the status
   pill, which is exactly what a `status || note` fallback used to cause. */
export function JourneyStageCard({ label, value, isDate, progress, edit, onChange, onOpen }: CardProps) {
  const [open, setOpen] = useState<"status" | "date" | "note" | "link" | null>(null);
  const [draftLink, setDraftLink] = useState("");
  const links = edit.links ?? [];

  /* A date stage keeps its date in the date pill only; a status stage seeds the
     pill from the board's own value until someone sets one. */
  const status = edit.status || (isDate ? "" : value);
  const date = edit.date || (isDate ? value : "");
  const when = shortDate(date);

  const close = () => setOpen(null);
  const addLink = () => {
    const url = draftLink.trim();
    if (!url) return;
    onChange({ links: [...links, { url }] });
    setDraftLink("");
    close();
  };

  const inlineField =
    "w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-900 outline-none focus:border-indigo-500 dark:border-dark-border2 dark:bg-dark-bg2 dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent";
  const ghostPill =
    "inline-flex items-center gap-1.5 rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-400 transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent";

  return (
    <div className="group/stage relative flex flex-col rounded-xl border border-slate-200 bg-white/80 p-3 transition-colors hover:border-indigo-300 dark:border-dark-border2 dark:bg-dark-bg3 dark:hover:border-dark-accent/50">
      {/* Header */}
      <div className="flex items-start justify-between gap-1">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-dark-text2">{label}</span>
        <button
          type="button"
          onClick={onOpen}
          title={`Open ${label}`}
          aria-label={`Open ${label} in a panel`}
          className="shrink-0 text-slate-300 opacity-0 transition-opacity hover:text-indigo-600 group-hover/stage:opacity-100 dark:text-dark-text3 dark:hover:text-dark-accent"
        >
          <Maximize2 className="h-3 w-3" />
        </button>
      </div>

      {/* Status — its own pill, its own dropdown */}
      <div className="relative mt-2">
        <button
          type="button"
          onClick={() => setOpen(open === "status" ? null : "status")}
          title={status || "Set a status"}
          aria-haspopup="listbox"
          aria-expanded={open === "status"}
          className={status ? `${JOURNEY_PILL_INDIGO} max-w-full` : ghostPill}
        >
          <span className="max-w-[110px] truncate">{status || "Set status"}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </button>

        {open === "status" && (
          <>
            <div className="fixed inset-0 z-40" onClick={close} />
            <ul
              role="listbox"
              className="absolute left-0 top-full z-50 mt-1 max-h-44 min-w-[150px] overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-xl dark:border-dark-border2 dark:bg-dark-bg2"
            >
              {JOURNEY_STATUSES.map((o) => (
                <li key={o}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={status === o}
                    onClick={() => { onChange({ status: o }); close(); }}
                    className={`w-full px-3 py-1.5 text-left text-[11px] font-semibold transition-colors ${
                      status === o
                        ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-100"
                        : "text-slate-700 hover:bg-slate-100 dark:text-dark-text2 dark:hover:bg-dark-bg3"
                    }`}
                  >
                    {o}
                  </button>
                </li>
              ))}
              {edit.status && (
                <li className="mt-1 border-t border-slate-100 pt-1 dark:border-dark-border2">
                  <button
                    type="button"
                    onClick={() => { onChange({ status: "" }); close(); }}
                    className="w-full px-3 py-1.5 text-left text-[11px] font-semibold text-slate-400 transition-colors hover:bg-slate-100 hover:text-rose-500 dark:text-dark-text3 dark:hover:bg-dark-bg3"
                  >
                    Clear status
                  </button>
                </li>
              )}
            </ul>
          </>
        )}
      </div>

      {/* Date — click the pill itself */}
      <div className="mt-2">
        {open === "date" ? (
          <input
            autoFocus
            type="date"
            value={edit.date ?? (isDate ? value.slice(0, 10) : "")}
            onChange={(e) => onChange({ date: e.target.value })}
            onBlur={close}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") close(); }}
            aria-label={`${label} date`}
            className={inlineField}
          />
        ) : (
          <button
            type="button"
            onClick={() => setOpen("date")}
            title={when ? `Change date (${when})` : "Set a date"}
            className={when ? JOURNEY_PILL_EMERALD : ghostPill}
          >
            <CalendarDays className="h-3 w-3 shrink-0" />
            {when || "Set date"}
          </button>
        )}
      </div>

      {/* Note — its own line, never the status pill */}
      <div className="mt-2 min-h-[18px]">
        {open === "note" ? (
          <input
            autoFocus
            type="text"
            defaultValue={edit.note ?? ""}
            onBlur={(e) => { onChange({ note: e.target.value }); close(); }}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") close(); }}
            placeholder="Add note…"
            aria-label={`${label} note`}
            className={inlineField}
          />
        ) : edit.note ? (
          <button
            type="button"
            onClick={() => setOpen("note")}
            title={edit.note}
            className="flex w-full items-start gap-1 text-left"
          >
            <StickyNote className="mt-0.5 h-3 w-3 shrink-0 text-slate-400 dark:text-dark-text3" />
            <span className="truncate text-[11px] text-slate-600 dark:text-dark-text2">{edit.note}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setOpen("note")}
            className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-300 transition-colors hover:text-indigo-600 dark:text-dark-text3 dark:hover:text-dark-accent"
          >
            <StickyNote className="h-3 w-3" /> Add note
          </button>
        )}
      </div>

      {/* Progress keeps its place between the fields and the media row. */}
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-100 dark:bg-dark-border2">
        <div className="h-full rounded-full bg-indigo-600 dark:bg-dark-accent" style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} />
      </div>

      {/* Media / links */}
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {links.map((link, li) => (
          <JourneyLinkChip
            key={`${link.url}-${li}`}
            link={link}
            onRemove={() => onChange({ links: links.filter((_, x) => x !== li) })}
          />
        ))}
        {open === "link" ? (
          <div className="mt-1 flex w-full items-center gap-1">
            <input
              autoFocus
              type="url"
              value={draftLink}
              onChange={(e) => setDraftLink(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") addLink(); if (e.key === "Escape") close(); }}
              placeholder="Paste link…"
              aria-label={`Add link to ${label}`}
              className={inlineField}
            />
            <button
              type="button"
              onClick={addLink}
              disabled={!draftLink.trim()}
              aria-label="Add link"
              className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-indigo-600 text-white disabled:opacity-40 dark:bg-dark-accent"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setOpen("link")}
            title="Attach a Drive, Dropbox, image or video link"
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-[9px] font-bold text-slate-400 transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent"
          >
            <Plus className="h-2.5 w-2.5" /> Link
          </button>
        )}
      </div>
    </div>
  );
}
