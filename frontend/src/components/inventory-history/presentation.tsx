import ColorableTable from "../table/ColorableTable";
import { useId, type ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight, ExternalLink, Info } from "lucide-react";
import type { InventoryEntry } from "../../lib/inventoryHistoryApi";
import { ThemedTooltip } from "../ui/ThemedTooltip";
import { SkTable } from "../ui/SkeletonPrimitives";
import { WorkspaceConnectionsSkeleton, WorkspaceRecordSkeleton } from "../loading/SopWorkspaceSkeletons";
import ColumnPill, { HEADER_TONE, PILL_LIFT, type HeaderTone } from "../ColumnPill";

const focus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50";
const controlSize = "min-h-11 sm:min-h-9 [@media(pointer:coarse)]:min-h-11 min-w-0 max-w-full";
export const control = `input-field ${controlSize} rounded-lg text-base sm:text-xs ${focus}`;
export const button = `btn-secondary ${controlSize} inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors duration-150 ${PILL_LIFT} ${focus}`;
export const linkButton = `inline-flex min-h-11 sm:min-h-6 [@media(pointer:coarse)]:min-h-11 min-w-0 max-w-full cursor-pointer items-center gap-1 text-xs font-medium text-dark-accent [overflow-wrap:anywhere] underline-offset-4 transition-colors duration-150 hover:underline ${focus}`;
export const sectionTitle = "flex min-w-0 items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-dark-text"; // ProductDrawer section heading
export const headerBadge = "rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300"; // ProductDrawer status badge
export const cell = "px-3 py-2.5 align-middle text-xs text-dark-text";
export const surface = "min-w-0 rounded-md border border-dark-border bg-dark-bg2 shadow-sm";
export const recordSurface = "min-w-0 rounded-xl border border-dark-border bg-dark-bg2/50 shadow-sm";

export function pillClass(tone: HeaderTone = "slate"): string {
  return `inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold leading-4 ring-1 ring-inset ${HEADER_TONE[tone]}`;
}

export function quantity(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("en-US", { maximumFractionDigits: 10 }) : "Unknown";
}
export function recorded(value: string | null | undefined): string {
  return !value?.trim() || /^(n\/a|unknown|null)$/i.test(value.trim()) ? "Unknown" : value;
}
/** ISO day → dd/mm/yyyy, the same format as the date filter inputs. */
export function day(value: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || "");
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}
export function timestamp(value: string | null | undefined): string {
  if (!value) return "Not yet";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Unknown" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}
export function safeLink(value: string | null | undefined): string | null {
  if (!value || /[\u0000-\u0020\\]/.test(value)) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password ? url.href : null; } catch { return null; }
}
export function safeOrigin(value: string | null | undefined): string | null {
  const href = safeLink(value);
  if (!href?.startsWith("/")) return null;
  const path = href.split(/[?#]/)[0];
  return ["/listing", "/products", "/customer-master"].includes(path) ? href : null;
}
export function historyLink(style: string, group?: string | null, origin?: string | null): string {
  const params = new URLSearchParams({ tab: "history", style });
  if (group) params.set("group", group);
  const safe = safeOrigin(origin); if (safe) params.set("origin", safe);
  return `/inventory-update?${params}`;
}
export function SourceLink({ href, children }: { href: string | null | undefined; children: ReactNode }) {
  const safe = safeLink(href);
  return safe ? <a href={safe} target="_blank" rel="noopener noreferrer" className={linkButton}><span className="min-w-0">{children}</span><ExternalLink size={14} className="shrink-0" aria-hidden="true" /></a> : null;
}
export function Tip({ children, label }: { children: ReactNode; label: string }) {
  const id = useId();
  return <ThemedTooltip content={<span id={id} className="block whitespace-normal text-left text-xs font-normal">{children}</span>}><button type="button" aria-label={label} aria-describedby={id} className={`inline-grid h-11 w-11 sm:h-6 sm:w-6 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text2 ${focus}`}><Info size={14} /></button></ThemedTooltip>;
}
export function Delta({ value }: { value: number | null }) {
  const positive = value !== null && value > 0, negative = value !== null && value < 0;
  return <span className={`${pillClass(positive ? "emerald" : negative ? "rose" : "slate")} whitespace-nowrap tabular-nums`}>
    {positive ? <ArrowUpRight size={16} aria-hidden="true" /> : negative ? <ArrowDownRight size={16} aria-hidden="true" /> : null}{positive ? "+" : ""}{quantity(value)}
  </span>;
}
export function HeadingCell({ children, tone = "indigo" }: { children: string; numeric?: boolean; tone?: HeaderTone }) {
  return <th scope="col" className="sticky top-0 z-20 border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center align-middle font-semibold"><ColumnPill label={children} tone={tone} /></th>;
}
const SKELETON_COLUMNS = ["Style", "What changed", "Requested by", "Variant quantities", "Operation", "Store / location", "Result", "Batch ID", "Follow-up", "Recorded date"]
  .map((label, index) => ({ key: label, label, kind: index === 0 ? "sku" as const : "text" as const, width: index === 0 ? 160 : 150 }));

/** Same skeleton system as Returns / OOS / Marketplace (components/loading/SopWorkspaceSkeletons). */
export function Loading({ label = "Loading inventory history…", kind = "table" }: { label?: string; kind?: "table" | "record" | "sources" }) {
  if (kind === "record") return <WorkspaceRecordSkeleton name={label} layout="split" />;
  if (kind === "sources") return <WorkspaceConnectionsSkeleton />;
  return <div role="status" aria-label={label} className="min-w-0 overflow-hidden rounded-md border border-dark-border bg-dark-bg2">
    <SkTable columns={SKELETON_COLUMNS} rows={8} rowHeight={56} headerPills className="[&_th]:!text-center [&_td]:!text-center [&_.tdo-skeleton-block]:mx-auto" />
  </div>;
}
export function Message({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return <div role={retry ? "alert" : "status"} className="flex min-h-28 flex-col items-center justify-center gap-3 rounded-md border border-dark-border bg-dark-bg2 p-4 text-center text-xs text-dark-text2">{children}{retry && <button type="button" className={button} onClick={retry}>Try again</button>}</div>;
}
export function Pagination({ page, pageSize, total, onChange, noun = "updates", busy = false }: { page: number; pageSize: number; total: number; onChange: (page: number) => void; noun?: string; busy?: boolean }) {
  const first = total ? (page - 1) * pageSize + 1 : 0;
  return <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-dark-text2"><span className="tabular-nums">{first.toLocaleString()}–{Math.min(page * pageSize, total).toLocaleString()} of {total.toLocaleString()} {noun}</span><div className="flex gap-2"><button type="button" className={button} disabled={busy || page <= 1} onClick={() => onChange(page - 1)}><ChevronLeft size={14} aria-hidden="true" />Previous</button><button type="button" className={button} disabled={busy || page * pageSize >= total} onClick={() => onChange(page + 1)}>Next<ChevronRight size={14} aria-hidden="true" /></button></div></div>;
}
export function Tabs<T extends string>({ items, value, onChange, label, disabled = false, id, variant = "page" }: { items: readonly { key: T; label: string }[]; value: T; onChange: (value: T) => void; label: string; disabled?: boolean; id?: string; variant?: "page" | "section" | "workspace" }) {
  const section = variant === "section";
  const strip = section
      ? "w-fit items-center gap-0.5 rounded-lg border border-dark-border bg-dark-bg2 p-0.5 shadow-sm" // compact sub-tab tray (DateRangeHeader preset style)
      : "w-fit flex-wrap items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 px-1.5 py-1 shadow-sm"; // SOP drawer tab tray
  return (
    <div
      role="tablist"
      aria-label={label}
      className={`flex min-w-0 max-w-full ${strip}`}
    >
      {items.map((item, index) => {
        const selected = value === item.key;
        const appearance = section
            ? `rounded-md px-3 py-1 ${selected ? "bg-indigo-500/10 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200" : "text-dark-text3 hover:text-dark-text2"}`
            : `rounded-md px-3 py-2 font-bold ${selected ? "bg-indigo-600 text-white shadow-sm" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`;
        return (
          <button
            type="button"
            role="tab"
            key={item.key}
            id={id ? `${id}-tab-${item.key}` : undefined}
            aria-controls={id ? `${id}-panel-${item.key}` : undefined}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(item.key)}
            onKeyDown={event => {
              const next = event.key === "ArrowRight" ? (index + 1) % items.length
                : event.key === "ArrowLeft" ? (index + items.length - 1) % items.length
                : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
              if (next >= 0) {
                event.preventDefault();
                onChange(items[next].key);
                (event.currentTarget.parentElement?.children[next] as HTMLButtonElement | undefined)?.focus();
              }
            }}
            className={`min-h-11 sm:min-h-9 [@media(pointer:coarse)]:min-h-11 min-w-0 cursor-pointer ${section ? "whitespace-nowrap" : "whitespace-normal"} text-xs font-semibold transition-colors duration-150 focus-visible:ring-inset ${focus} ${appearance}`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function EntryTable({ entries, selectedGroup, onCheck }: { entries: InventoryEntry[]; selectedGroup?: string | null; onCheck?: (entry: InventoryEntry) => void }) {
  return <div role="region" aria-label="Recorded variant inventory changes" tabIndex={0} className="min-w-0 max-w-full overflow-x-auto rounded-md border border-dark-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent"><ColorableTable id="presentation-1"><table className="w-full min-w-[900px] border-collapse text-left"><caption className="sr-only">Recorded variant inventory changes</caption><thead><tr><HeadingCell tone="indigo">Date / variant SKU</HeadingCell><HeadingCell tone="teal">Operation / requester</HeadingCell><HeadingCell tone="sky" numeric>Before → After</HeadingCell><HeadingCell tone="emerald" numeric>Diff</HeadingCell><HeadingCell tone="amber">Reason / source</HeadingCell></tr></thead><tbody>{entries.map(entry => <tr key={entry.id} className={`border-b border-dark-border/50 last:border-0 ${selectedGroup === entry.group_id ? "bg-dark-accent/5" : "bg-dark-bg2"} h-10`}>
    <td className={`${cell} text-center`}><div>{day(entry.recorded_date) || recorded(entry.recorded_date_raw)}</div><div className="mt-2 break-all font-medium">{entry.sku}</div></td>
    <td className={`${cell} text-center`}><div>{recorded(entry.operation).replace(/[_-]/g, " ").toLowerCase().replace(/^./, value => value.toUpperCase())}</div><div className="mt-2 text-dark-text2">Requested by {recorded(entry.requested_by)}</div></td>
    <td className={`${cell} text-center tabular-nums`}><div className="whitespace-nowrap">{quantity(entry.before)} → {quantity(entry.after)}</div><span className="sr-only">Historical After quantity</span></td>
    <td className={`${cell} text-center`}><div><Delta value={entry.calculated_diff} /> calculated</div><div className="mt-2 tabular-nums">Sheet reports {quantity(entry.reported_diff)}</div>{entry.mismatch && <div className="mt-2 flex flex-col items-center"><span className={pillClass("amber")}>Does not match</span>{onCheck && <button type="button" className={linkButton} onClick={() => onCheck(entry)}>Request a check</button>}</div>}</td>
    <td className={`${cell} min-w-64 max-w-md text-center`}><div className="whitespace-pre-wrap break-words">{recorded(entry.reason)}</div>{selectedGroup !== entry.group_id && <SourceLink href={entry.source_url}>Slack</SourceLink>}<details className="mt-2 text-left"><summary className={`${linkButton} list-item text-center`}>Recorded details</summary><dl className="mt-2 space-y-3 break-words">{[
      ["Update date", entry.recorded_date_raw], ["Full SKU", entry.sku], ["Operation as recorded", entry.operation], ["Before as recorded", entry.raw_before], ["Historical After quantity", entry.raw_after], ["Reported difference", entry.raw_reported_diff], ["Requested by", entry.requested_by], ["Reason", entry.reason], ["Source", entry.source], ["Store / channel and location", entry.store_location_raw], ["Exact applied timestamp", entry.exact_applied_raw], ["Result", entry.result], ["Verified quantity and checked time", entry.verified_quantity_raw], ["Update / batch reference", entry.batch_id],
    ].map(([label, value]) => <div key={label}><dt className="font-medium text-dark-text2">{label}</dt><dd className="mt-1 whitespace-pre-wrap">{recorded(value)}</dd></div>)}</dl>{entry.issues.length > 0 && <ul className="mt-3 list-inside list-disc text-dark-text2">{entry.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}</details></td>
  </tr>)}</tbody></table></ColorableTable></div>;
}
