import { Box, CalendarDays, CircleDot, Clock3, ExternalLink, Hash, ImageIcon, Layers, Link2, Package, Store } from "lucide-react";
import { ConfigurableInfoCards, type RowModalInfoLayoutController } from "../data-workspace/ConfigurableRowModal";
import { formatTemplateDate } from "../../lib/dates";

export function ReadOnlyRowInfoCards({ row, layout, excludedHeaders = [] }: {
  row: Record<string, string>;
  layout: RowModalInfoLayoutController;
  excludedHeaders?: string[];
}) {
  const fields = layout.availableHeaders.filter(header => header && header !== "Source Sheet" && !header.startsWith("_") && !excludedHeaders.includes(header));
  const items = fields.map(header => {
    const value = String(row[header] || "").trim();
    const href = value.startsWith("www.") ? `https://${value}` : value;
    const isUrl = /^(https?:\/\/|www\.)/i.test(value);
    const image = isUrl && (/image|photo|thumbnail|picture/i.test(header) || /\.(png|jpe?g|gif|webp|avif)(?:[?#]|$)/i.test(href));
    const sku = /^sku$/i.test(header);
    const order = /^order\s*#$/i.test(header);
    const style = /^style(?: number)?$/i.test(header);
    const vendor = /vendor|brand/i.test(header);
    const status = /status|priority|stage/i.test(header);
    const inventory = /^inventory$/i.test(header);
    const quantity = /^(qty|quantity)$/i.test(header);
    const timestamp = /synced|updated/i.test(header);
    const date = /date/i.test(header);
    const numeric = (inventory || quantity) && /^-?\d+(?:\.\d+)?$/.test(value);
    const warning = status && /out of stock|blocked|failed|cancelled|rejected/i.test(value) || inventory && numeric && Number(value) <= 0;
    const pending = status && /low stock|pending|waiting|incomplete|not complete|not approved/i.test(value);
    const positive = status && !warning && !pending && /in stock|complete|approved/i.test(value);
    const tone = warning ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300"
      : pending ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300"
        : positive ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300"
          : "border-slate-200 bg-slate-50 text-slate-700 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2";
    const Icon = image ? ImageIcon : sku ? Layers : order || style ? Hash : vendor ? Store : status ? CircleDot : inventory ? Package : quantity ? Box : timestamp ? Clock3 : date ? CalendarDays : Link2;
    const parsedTimestamp = timestamp && value ? new Date(value) : null;
    const displayValue = parsedTimestamp && !Number.isNaN(parsedTimestamp.getTime())
      ? parsedTimestamp.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
      : date ? formatTemplateDate(value) : value;
    const tokens = sku || order ? value.split(",").map(item => item.trim()).filter(Boolean) : [];
    // Fit the label and displayed value rather than assigning every field a wide preset.
    const labelWidth = header.length * 5.4 + 42;
    const tokenWidths = tokens.map(token => token.length * 6.7 + 16);
    const contentWidth = tokens.length ? tokenWidths.reduce((sum, size) => sum + size, 0) + (tokens.length - 1) * 4
      : numeric ? value.length * 14 + 34
        : status ? value.length * 6 + 30 : displayValue.length * (style ? 7.8 : 6.8);
    const width = image ? 160 : Math.ceil(Math.min(320, Math.max(numeric ? 88 : 104, labelWidth, contentWidth + 24)));
    let tokenRows = 1, rowWidth = 0;
    for (const tokenWidth of tokenWidths) {
      if (rowWidth && rowWidth + 4 + tokenWidth > width - 24) { tokenRows++; rowWidth = 0; }
      rowWidth += (rowWidth ? 4 : 0) + Math.min(tokenWidth, width - 24);
    }
    const height = image ? 190 : Math.max(80, 52 + tokenRows * 24);

    return {
      id: header, label: header, defaultSize: { width, height },
      content: <article className={`relative flex h-full min-h-0 flex-col overflow-hidden rounded-xl border bg-white dark:bg-dark-bg2 ${warning ? "border-rose-200 dark:border-rose-500/25" : "border-slate-200 dark:border-dark-border"}`}>
        {warning && <span className="absolute inset-y-3 left-0 w-0.5 rounded-r bg-rose-400" aria-hidden="true" />}
        <div data-card-drag-handle="true" title={layout.canConfigure ? "Drag to move" : header} className={`flex shrink-0 items-center gap-1.5 px-3 pt-3 ${layout.canConfigure ? "cursor-grab active:cursor-grabbing" : ""}`}>
          <Icon size={12} aria-hidden="true" className={`shrink-0 ${warning ? "text-rose-400" : "text-slate-400 dark:text-dark-text3"}`} />
          <span title={header} className="truncate text-[10px] font-medium leading-4 text-slate-500 dark:text-dark-text3">{header}</span>
        </div>
        <div data-prevent-card-drag="true" className={`flex min-h-0 flex-1 select-text overflow-auto px-3 pb-3 pt-1.5 custom-scrollbar ${image ? "" : "items-center"}`}>
          {image ? <a href={href} target="_blank" rel="noreferrer" aria-label={`Open ${row.Style || header} image`} className="block h-full w-full overflow-hidden rounded-lg bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 dark:bg-dark-bg3"><img src={href} alt={row.Style || header} loading="lazy" className="h-full w-full object-contain" /></a>
            : !value ? <span className="text-xs text-slate-400 dark:text-dark-text3">Not set</span>
              : numeric ? <div className="flex items-baseline gap-1.5"><span className={`text-xl font-semibold leading-none tracking-tight tabular-nums ${warning ? "text-rose-600 dark:text-rose-300" : "text-slate-900 dark:text-dark-text"}`}>{value}</span><span className="text-[10px] text-slate-400 dark:text-dark-text3">units</span></div>
                : status ? <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-medium leading-4 ${tone}`}><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" /><span className="break-words">{value}</span></span>
                  : tokens.length ? <div className="flex w-full flex-wrap gap-1">{tokens.map((token, index) => <span key={`${token}-${index}`} className={`max-w-full break-all rounded-md border px-1.5 py-0.5 font-mono text-[11px] leading-4 ${sku ? "border-sky-100 bg-sky-50 text-sky-800 dark:border-sky-500/20 dark:bg-sky-500/10 dark:text-sky-200" : "border-indigo-100 bg-indigo-50 text-indigo-800 dark:border-indigo-500/20 dark:bg-indigo-500/10 dark:text-indigo-200"}`}>{token}</span>)}</div>
                    : isUrl ? <a href={href} target="_blank" rel="noreferrer" title={value} className="inline-flex min-w-0 items-center gap-1.5 text-xs text-indigo-700 underline decoration-indigo-200 underline-offset-4 dark:text-indigo-300"><span className="break-all">{value.replace(/^https?:\/\//i, "")}</span><ExternalLink size={11} className="shrink-0" /></a>
                      : <span title={displayValue} className={`break-words text-xs leading-5 text-slate-900 dark:text-dark-text ${style ? "font-mono font-bold tracking-tight" : vendor ? "font-semibold" : "font-medium tabular-nums"}`}>{displayValue}</span>}
        </div>
      </article>,
    };
  });
  return <ConfigurableInfoCards items={items} layout={layout} freeform compact canvasMinHeight={160} />;
}
