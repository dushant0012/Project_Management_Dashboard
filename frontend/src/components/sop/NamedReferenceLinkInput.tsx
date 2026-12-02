import { useId } from "react";

export type ReferenceLink = { title: string; url: string; category?: "assigned" | "employee" };
export function normalizeReferenceLinks(items: unknown): ReferenceLink[] {
  if (!Array.isArray(items)) return [];
  const links = new Map<string, ReferenceLink>();
  for (const item of items) {
    const url = typeof item === "string" ? item.trim() : String(item?.url || item?.href || item?.link || "").trim();
    const title = typeof item === "string" ? url : String(item?.title || item?.label || url).trim() || url;
    const category = item?.category === "assigned" || item?.category === "employee" ? item.category : undefined;
    if (url && (!links.has(url) || (links.get(url)?.title === url && title !== url))) links.set(url, { url, title, ...(category ? { category } : {}) });
  }
  return [...links.values()];
}

export function isReferenceUrl(value: string): boolean {
  try { return ["https:", "http:"].includes(new URL(value).protocol); } catch { return false; }
}

export default function NamedReferenceLinkInput({ name, url, disabled = false, onNameChange, onUrlChange, onAdd }: {
  name: string; url: string; disabled?: boolean;
  onNameChange: (value: string) => void; onUrlChange: (value: string) => void; onAdd: () => void;
}) {
  const id = useId();
  const field = "min-h-11 w-full min-w-0 rounded-md border border-dark-border bg-dark-bg px-3 text-xs text-dark-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50";
  return <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
    <label htmlFor={id + "-name"} className="min-w-0 space-y-1 text-xs text-dark-text2"><span>Name (optional)</span>
      <input id={id + "-name"} value={name} maxLength={200} disabled={disabled} onChange={event => onNameChange(event.target.value)} className={field} />
    </label>
    <label htmlFor={id + "-url"} className="min-w-0 space-y-1 text-xs text-dark-text2"><span>URL</span>
      <input id={id + "-url"} type="url" value={url} disabled={disabled} onChange={event => onUrlChange(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter" && url.trim()) { event.preventDefault(); onAdd(); } }}
        placeholder="https://..." className={field} />
    </label>
    <button type="button" disabled={disabled || !url.trim()} onClick={onAdd}
      className="min-h-11 cursor-pointer rounded-md border border-dark-border bg-dark-bg3 px-4 text-xs font-semibold text-dark-text transition-colors duration-150 hover:bg-dark-bg2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50 disabled:cursor-not-allowed disabled:opacity-50">{disabled ? "Saving..." : "Add"}</button>
  </div>;
}
