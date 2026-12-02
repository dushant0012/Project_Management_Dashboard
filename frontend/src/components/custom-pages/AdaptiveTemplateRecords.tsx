import { ArrowUpRight, Tag } from "lucide-react";
import { smartTemplateProfile } from "../../lib/customPagePresentationDefaults";

type Row = Record<string, string>;

const visibleHeaders = (headers: string[]) => headers.filter(header => header && !header.startsWith("_"));
const hasValue = (value: unknown) => String(value ?? "").trim() !== "";
const isImage = (value: unknown) => /^(?:https?:\/\/|data:image\/)/i.test(String(value ?? "").trim());

function Value({ value }: { value: unknown }) {
  const text = String(value ?? "").trim();
  if (!text) return <span className="text-dark-text3">—</span>;
  if (/^https?:\/\//i.test(text)) return <a href={text} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 truncate text-indigo-300 hover:text-indigo-200" onClick={event => event.stopPropagation()}>{text}<ArrowUpRight size={11} className="shrink-0" /></a>;
  return <span className="whitespace-pre-wrap break-words text-dark-text2">{text}</span>;
}

export function AdaptiveExpandedRow({ row, headers, onOpenTags }: { row: Row; headers: string[]; onOpenTags: () => void }) {
  const fields = visibleHeaders(headers).filter(header => hasValue(row[header]));
  return (
    <div className="border-t border-dark-border bg-dark-bg/45 px-4 py-4">
      <div className="mb-3 flex items-center justify-between gap-3"><div><h4 className="text-xs font-bold text-dark-text">Record details</h4><p className="mt-0.5 text-[10px] text-dark-text3">All populated fields from the selected data source</p></div><button type="button" onClick={onOpenTags} className="btn-secondary h-8 px-2.5 text-[10px]"><Tag size={12} />Tags</button></div>
      <dl className="grid gap-px overflow-hidden rounded-lg border border-dark-border bg-dark-border sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {fields.map(header => <div key={header} className="min-w-0 bg-dark-bg2 px-3 py-2.5"><dt className="truncate text-[9px] font-semibold text-dark-text3" title={header}>{header}</dt><dd className="mt-1 min-w-0 text-[11px]"><Value value={row[header]} /></dd></div>)}
      </dl>
    </div>
  );
}

export function AdaptiveRecordCardGrid({ rows, headers, onOpenDetails, onOpenTags, columnOverrides }: { rows: Row[]; headers: string[]; onOpenDetails: (row: Row) => void; onOpenTags: (row: Row) => void; columnOverrides?: Record<string, { emoji?: string; color?: string }> }) {
  const fields = visibleHeaders(headers);
  const profile = smartTemplateProfile(fields.map(name => ({ name })));
  const primary = profile.primaryColumn || fields[0] || "";
  const image = profile.imageColumn;
  const supporting = fields.filter(header => header !== primary && header !== image).slice(0, 5);
  if (!rows.length) return <div className="grid min-h-52 place-items-center rounded-xl border border-dashed border-dark-border bg-dark-bg2 text-xs text-dark-text3">No records match the current filters.</div>;
  return (
    <div className="grid grid-cols-1 gap-3 pb-3 md:grid-cols-2 xl:grid-cols-3">
      {rows.map((row, index) => (
        <article key={row._row_id || `${row[primary] || "record"}-${index}`} className="group overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm transition-colors hover:border-indigo-500/35">
          {image && isImage(row[image]) && <div className="h-32 overflow-hidden border-b border-dark-border bg-dark-bg3"><img src={row[image]} alt="" loading="lazy" className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]" /></div>}
          <button type="button" onClick={() => onOpenDetails(row)} className="block w-full p-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">
            <div className="flex items-start justify-between gap-3"><h3 className="line-clamp-2 text-xs font-bold leading-5 text-dark-text">{row[primary] || `Record ${index + 1}`}</h3><ArrowUpRight size={15} className="mt-0.5 shrink-0 text-dark-text3 transition-colors group-hover:text-indigo-400" /></div>
            <dl className="mt-3 space-y-2">{supporting.filter(header => hasValue(row[header])).map(header => {
              const colOverride = columnOverrides?.[header];
              return (
                <div key={header} className="grid grid-cols-[minmax(72px,0.7fr)_minmax(0,1.3fr)] gap-2 text-[10px]">
                  <dt className="truncate text-dark-text3 flex items-center gap-1" title={header}>
                    {colOverride?.emoji && <span className="select-none leading-none shrink-0">{colOverride.emoji}</span>}
                    <span className="truncate">{header}</span>
                  </dt>
                  <dd className={`truncate text-right font-medium ${colOverride?.color ? "rounded px-1.5 py-0.5 text-slate-900 dark:text-dark-text font-semibold" : "text-dark-text2"}`} style={colOverride?.color ? { backgroundColor: `${colOverride.color}45`, border: `1px solid ${colOverride.color}80` } : undefined} title={row[header]}>{row[header]}</dd>
                </div>
              );
            })}</dl>
          </button>
          <div className="flex justify-end border-t border-dark-border px-3 py-2"><button type="button" onClick={() => onOpenTags(row)} className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[10px] font-semibold text-dark-text3 transition-colors hover:bg-indigo-500/10 hover:text-indigo-300"><Tag size={11} />Tags</button></div>
        </article>
      ))}
    </div>
  );
}
