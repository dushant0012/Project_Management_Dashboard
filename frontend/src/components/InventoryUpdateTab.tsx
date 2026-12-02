import { SkBlock } from "./ui/SkeletonPrimitives";
import PageSkeleton from "./ui/PageSkeleton";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import React, { useEffect, useMemo, useState } from "react";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { useTheme } from "../context/ThemeContext";
import { Paperclip, ChevronDown, ChevronRight, RefreshCw, Mail, ExternalLink, Tag } from "lucide-react";

// Accordion-style "Inventory update" tab for Product Errors.
// Feed = emails received at sales@ + info@thedressoutlet.com (last 7 days,
// via the Freshdesk-backed /inventory-update-emails endpoint), filtered to
// emails that have attachments OR mention inventory / "New/Update" keywords.
// Two filter bubbles: "Inventory" (emails with attachments) and "New/Update"
// (keyword-matched emails).
// The Inventory Update Google Sheet is still loaded alongside: when a feed
// email matches a sheet row (joined on the hidden Freshdesk ticket column),
// the expanded panel shows the SAME "Spreadsheet details" grid as before
// (Date Run, Company, Scan Window, etc). Otherwise it shows email details.

interface EmailItem {
  ticket_id: number | string;
  source?: "freshdesk" | "zoho" | string;
  subject: string;
  from: string;
  to: string;
  date: string;
  status: string;
  has_attachments: boolean | null;
  attachment_kind?: "doc" | "image" | "none" | null;
  matched_keywords: string[];
  inventory_mention: boolean;
  categories: string[];
  snippet: string;
  designer?: string;
}
interface EmailFeed {
  emails: EmailItem[];
  window_days: number;
  inboxes: string[];
  attachment_checks_pending: number;
}
interface SheetPayload {
  headers: string[];
  rows: { values: string[] }[];
}
interface FreshdeskAttachment { name: string; url: string; content_type?: string; size?: number; }
interface FreshdeskDetail {
  ticket_id?: number | string;
  subject?: string;
  requester?: string;
  status?: string;
  created_at?: string;
  body_html?: string;
  body_text?: string;
  attachments?: FreshdeskAttachment[];
  conversations?: { from?: string; body_text?: string; body_html?: string; created_at?: string; attachments?: FreshdeskAttachment[] }[];
  error?: string;
}

function authHeaders(): HeadersInit {
  // App stores the JWT under "tdo_token" (same key the rest of the app uses).
  const t = localStorage.getItem("tdo_token") || "";
  return t ? { Authorization: `Bearer ${t}` } : {};
}

const isBlank = (v: string) => !v || !v.trim() || v.trim() === "-" || v.trim().toLowerCase() === "n/a";
const fmtDate = (iso: string) => (iso ? iso.slice(0, 10) : "");

// An email counts as "Inventory" when it has a DOCUMENT attachment (pdf/csv/xls).
// While the backend hasn't classified an attachment yet (attachment_kind missing
// or null — e.g. right after a rollout, before the enrichment runs), fall back to
// has_attachments so the count/badges never regress to 0. Strict doc-only
// filtering kicks in automatically the moment the row is classified.
const isInventoryDoc = (e: EmailItem) =>
  e.attachment_kind === "doc" || (e.attachment_kind == null && e.has_attachments === true);

// ── Freshdesk email standardization ──────────────────────────────
// Sender emails arrive as raw HTML full of the sender's own inline styling
// (dark-mode colors, Outlook/Word markup, Mac Mail wrappers), so they render
// inconsistently. We strip ALL sender styling and keep only safe structural
// tags, then render inside FD_EMAIL_CLASS so every email looks uniform in the
// dashboard's own theme.
const FD_ALLOWED_TAGS = new Set([
  "p", "br", "a", "ul", "ol", "li", "strong", "b", "em", "i", "u", "blockquote",
  "span", "div", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody",
  "tr", "td", "th", "pre", "code", "hr", "img",
]);
const FD_KEEP_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href"]),
  img: new Set(["src", "alt"]),
};

function sanitizeEmailHtml(raw: string): string {
  if (!raw || !raw.trim()) return "";
  // Kill HTML comments first (removes Outlook/Word <!--[if ...]> conditionals).
  const cleaned = raw.replace(/<!--[\s\S]*?-->/g, "");
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(cleaned, "text/html");
  } catch {
    return cleaned.replace(/<[^>]+>/g, ""); // fallback: plain text
  }
  // Remove non-content / styling tags outright; unwrap <font> (keep its text).
  doc.querySelectorAll("style, script, meta, link, title, head, font, o\\:p, xml").forEach((n) => {
    if (n.tagName.toLowerCase() === "font") {
      const p = n.parentNode;
      if (p) while (n.firstChild) p.insertBefore(n.firstChild, n);
    }
    n.remove();
  });
  const walk = (el: Element) => {
    Array.from(el.children).forEach(walk);
    const tag = el.tagName.toLowerCase();
    if (!FD_ALLOWED_TAGS.has(tag)) {
      // Disallowed tag: unwrap it, keeping its (already-cleaned) children.
      const p = el.parentNode;
      if (p) {
        while (el.firstChild) p.insertBefore(el.firstChild, el);
        p.removeChild(el);
      }
      return;
    }
    const keep = FD_KEEP_ATTRS[tag] || new Set<string>();
    Array.from(el.attributes).forEach((a) => {
      if (!keep.has(a.name.toLowerCase())) el.removeAttribute(a.name);
    });
    if (tag === "a") {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noreferrer noopener");
    }
  };
  Array.from(doc.body.children).forEach(walk);
  return doc.body.innerHTML.trim();
}

const htmlToText = (raw: string): string => {
  if (!raw) return "";
  try { return (new DOMParser().parseFromString(raw, "text/html").body.textContent || "").trim(); }
  catch { return raw.replace(/<[^>]+>/g, "").trim(); }
};

// "Not a real message" set (mirrors the backend feed filter) — hides system /
// automated conversation entries (assigned-to-group, bounces, escalation notes…).
const FD_NOISE_RE = /undelivered|returned to sender|mailer-daemon|assigned to group|\bchat\b|escalat|\brefund|\breturn(?:s|ed|ing)?\b|new customer message|contact form|delivery status notification/i;

// Uniform wrapper: forces link colour, image sizing, list/table spacing and a
// transparent background regardless of whatever the sender's HTML tried to do.
const FD_EMAIL_CLASS =
  "text-[12px] leading-relaxed text-slate-700 dark:text-dark-text2 break-words " +
  "[&_a]:text-indigo-600 dark:[&_a]:text-indigo-400 [&_a]:underline [&_a]:break-all " +
  "[&_img]:max-w-full [&_img]:h-auto [&_img]:rounded " +
  "[&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 " +
  "[&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-slate-200 dark:[&_td]:border-dark-border [&_td]:px-2 [&_td]:py-1 " +
  "[&_h1]:text-[13px] [&_h2]:text-[13px] [&_h3]:text-[12px] [&_*]:!bg-transparent";

export default function InventoryUpdateTab() {
  const { theme } = useTheme();
  const isLight = theme === "light";
  const [feed, setFeed] = useState<EmailFeed | null>(null);
  const [sheet, setSheet] = useState<SheetPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useUserPreferenceState("inventoryUpdate.search", "");
  // Filter bubbles: "Inventory" = emails with attachments, "New/Update" = keyword matches.
  const [fltInventory, setFltInventory] = useState(false);
  const [fltNewUpdate, setFltNewUpdate] = useState(false);
  const [selectedDesigner, setSelectedDesigner] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [showFd, setShowFd] = useState(false);
  const [fd, setFd] = useState<FreshdeskDetail | null>(null);
  const [fdLoading, setFdLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError("");
    setSelected(null);
    try {
      const [feedRes, sheetRes] = await Promise.allSettled([
        fetch("/api/seo/inventory-update-emails", { headers: authHeaders(), credentials: "include" }),
        fetch("/api/seo/inventory-update-sheet", { headers: authHeaders(), credentials: "include" }),
      ]);
      if (feedRes.status !== "fulfilled" || !feedRes.value.ok) {
        throw new Error(`Email feed load failed${feedRes.status === "fulfilled" ? ` (HTTP ${feedRes.value.status})` : ""}`);
      }
      setFeed(await feedRes.value.json());
      // Sheet is enrichment-only — never fail the tab if it can't load.
      if (sheetRes.status === "fulfilled" && sheetRes.value.ok) {
        try { setSheet(await sheetRes.value.json()); } catch { setSheet(null); }
      } else {
        setSheet(null);
      }
    } catch (e: any) {
      setError(e?.message || "Failed to load inventory emails");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const emails = feed?.emails ?? [];
  const inventoryCount = useMemo(() => emails.filter(isInventoryDoc).length, [emails]);
  const newUpdateCount = useMemo(() => emails.filter((e) => e.matched_keywords.length > 0).length, [emails]);

  // Count of each designer/platform in the feed.
  const designerCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of emails) {
      const d = e.designer || "Other";
      counts[d] = (counts[d] || 0) + 1;
    }
    return counts;
  }, [emails]);

  // All unique designer names for the dropdown filter.
  const allDesigners = useMemo(() => {
    const s = new Set<string>();
    let hasOther = false;
    for (const e of emails) {
      if (e.designer) {
        if (e.designer === "Other") {
          hasOther = true;
        } else {
          s.add(e.designer);
        }
      }
    }
    const list = Array.from(s).sort();
    if (hasOther) {
      list.push("Other");
    }
    return list;
  }, [emails]);

  // ── Sheet join (same column logic as the original tab) ──────────
  const sheetHeaders = sheet?.headers ?? [];
  const sheetNorm = useMemo(() => sheetHeaders.map((h) => h.trim().toLowerCase()), [sheetHeaders]);
  // Hide BOTH the ticket column AND the freshdesk-link column from the
  // spreadsheet details (we only keep their fetched Freshdesk detail).
  const hiddenIdxs = useMemo(
    () => new Set(sheetNorm.map((h, i) => (h === "ticket" || h.includes("ticket") || h.includes("freshdesk")) ? i : -1).filter((i) => i >= 0)),
    [sheetNorm]
  );
  const ticketIdx = useMemo(() => {
    const f = sheetNorm.findIndex((h) => h.includes("freshdesk"));
    return f >= 0 ? f : sheetNorm.findIndex((h) => h === "ticket" || h.includes("ticket"));
  }, [sheetNorm]);
  const visibleCols = useMemo(() => sheetHeaders.map((_, i) => i).filter((i) => !hiddenIdxs.has(i)), [sheetHeaders, hiddenIdxs]);
  // Map: freshdesk ticket id -> sheet row (join key for the email feed)
  const ticketRowMap = useMemo(() => {
    const m = new Map<string, { values: string[] }>();
    if (!sheet || ticketIdx < 0) return m;
    for (const r of sheet.rows) {
      const match = (r.values[ticketIdx] || "").match(/(\d{3,})/);
      if (match) m.set(match[1], r);
    }
    return m;
  }, [sheet, ticketIdx]);
  const sheetCell = (r: { values: string[] }, i: number) => (i >= 0 && i < r.values.length ? r.values[i] : "");

  const filtered = useMemo(() => {
    let list = emails.map((e, i) => ({ e, i }));
    // Bubble filters: none active = all; both active = union of both sets.
    if (fltInventory || fltNewUpdate) {
      list = list.filter(({ e }) =>
        (fltInventory && isInventoryDoc(e)) ||
        (fltNewUpdate && e.matched_keywords.length > 0)
      );
    }
    // Designer filter
    if (selectedDesigner) {
      list = list.filter(({ e }) => e.designer === selectedDesigner);
    }
    const needle = search.trim().toLowerCase();
    if (needle) {
      list = list.filter(({ e }) =>
        [e.subject, e.from, e.to, e.snippet, e.designer ?? "", ...e.matched_keywords]
          .some((v) => (v || "").toLowerCase().includes(needle))
      );
    }
    return list;
  }, [emails, fltInventory, fltNewUpdate, selectedDesigner, search]);

  // Standardized, trimmed message list for the Freshdesk modal: the original
  // email + at most ONE genuine reply. System / automated / noise entries are
  // hidden, and each message's HTML is sanitized to a uniform look.
  const fdMessages = useMemo(() => {
    type Msg = { from?: string; created_at?: string; html: string; attachments?: FreshdeskAttachment[] };
    if (!fd || fd.error) return [] as Msg[];
    const out: Msg[] = [];
    const toHtml = (raw: string) =>
      sanitizeEmailHtml(/<[a-z][\s\S]*>/i.test(raw) ? raw : raw.replace(/\n/g, "<br/>"));
    const origHtml = toHtml(fd.body_html || fd.body_text || "");
    if (htmlToText(origHtml)) {
      out.push({ from: fd.requester, created_at: fd.created_at, html: origHtml, attachments: fd.attachments });
    }
    for (const c of fd.conversations || []) {
      if (out.length >= 2) break; // original + max 1 reply
      const raw = c.body_html || c.body_text || "";
      const text = htmlToText(raw);
      if (!text) continue;
      if (FD_NOISE_RE.test(`${c.from || ""} ${text}`)) continue;
      const html = toHtml(raw);
      if (!htmlToText(html)) continue;
      out.push({ from: c.from, created_at: c.created_at, html, attachments: c.attachments });
    }
    return out;
  }, [fd]);

  const toggleRow = async (idx: number) => {
    if (selected === idx) {
      setSelected(null);
      return;
    }
    setSelected(idx);
    setShowFd(false);
    setFd(null);
    const ticket = String(emails[idx]?.ticket_id ?? "").trim();
    if (ticket && !ticket.startsWith("zoho:")) {
      setFdLoading(true);
      try {
        const res = await fetch(`/api/seo/freshdesk-ticket-detail?ticket=${encodeURIComponent(ticket)}`, {
          headers: authHeaders(),
          credentials: "include",
        });
        if (res.ok) setFd(await res.json());
        else setFd({ error: `Freshdesk load failed (HTTP ${res.status})` });
      } catch (e: any) {
        setFd({ error: e?.message || "Freshdesk load failed" });
      } finally {
        setFdLoading(false);
      }
    }
  };

  return (
    <PageLoadingBoundary skeletonKey="inventory_update" name="Inventory Update" loading={loading && !feed} error={!!error && !feed} scope="local" contentOnly>
<div className="card overflow-hidden flex flex-col h-full min-h-[calc(100vh-230px)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-dark-border px-4 py-2.5 shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-dark-text">
            <Mail size={15} className="text-indigo-400" /> Inventory update
            {feed && (
              <span className="text-[11px] font-normal text-dark-text3">
                · {filtered.length} items · last {feed.window_days} days
              </span>
            )}
          </div>
          {/* Filter bubbles */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFltInventory((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold transition-all ${fltInventory ? "bg-emerald-600 border-emerald-600 text-white" : "bg-dark-bg3 border-dark-border text-dark-text2 hover:bg-dark-bg2 hover:text-dark-text"}`}
              title="Emails with a document attachment (PDF / CSV / Excel), excluding customer image-only mail"
            >
              <Paperclip size={11} className={fltInventory ? "text-white" : "text-emerald-500/70"} />
              Inventory
              <span className={`rounded-full px-1.5 text-[10px] ${fltInventory ? "bg-white/20 text-white" : "bg-dark-bg2 text-dark-text3"}`}>{inventoryCount}</span>
            </button>
            <button
              type="button"
              onClick={() => setFltNewUpdate((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold transition-all ${fltNewUpdate ? "bg-dark-accent border-dark-accent !text-white [&_*]:!text-white" : "bg-dark-bg3 border-dark-border text-dark-text2 hover:bg-dark-bg2 hover:text-dark-text"}`}
              title="Emails mentioning: new styles, sales, closeout, discontinued, clearance, liquidation, overstock, promo, discount, new arrivals, retiring, last chance"
            >
              <Tag size={11} className={fltNewUpdate ? "!text-white" : "text-indigo-500/70"} />
              New/Update
              <span className={`rounded-full px-1.5 text-[10px] ${fltNewUpdate ? "bg-white/20 !text-white" : "bg-dark-bg2 text-dark-text3"}`}>{newUpdateCount}</span>
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {allDesigners.length > 0 && (
            <select
              value={selectedDesigner}
              onChange={(ev) => { setSelectedDesigner(ev.target.value); setSelected(null); }}
              className="input-field h-8 text-[11px] pr-6 min-w-[120px] max-w-[200px] truncate"
              title="Filter by designer"
            >
              <option value="">All Designers ({emails.length})</option>
              {allDesigners.map((d) => (
                <option key={d} value={d}>
                  {d} ({designerCounts[d] || 0})
                </option>
              ))}
            </select>
          )}
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search…"
            className="input-field h-8 w-48 text-[11px]"
          />
          <button type="button" onClick={load} className="btn-secondary h-8 inline-flex items-center gap-1.5 text-[11px]">
            <RefreshCw size={12} /> Refresh
          </button>
        </div>
      </div>

      {/* Body: Accordion list */}
      <div className="overflow-y-auto p-4 flex-1 min-h-0 custom-scrollbar" style={{ minHeight: 'calc(100vh - 280px)' }}>
        {(<PageLoadingBoundary loading={loading} compact skeleton={<PageSkeleton name="inventory updates"><div className="space-y-3">{[0, 1, 2, 3, 4, 5].map(row => <div key={row} className="flex items-center gap-4 rounded-xl border border-dark-border px-4 py-3.5"><SkBlock width={20} height={20} /><div className="flex-1 space-y-2"><SkBlock width="40%" height={13} /><SkBlock width="70%" height={11} /></div><SkBlock width={80} height={20} /></div>)}</div></PageSkeleton>}>{loading ? null : error ? (
          <div className="flex h-full items-center justify-center text-xs text-red-400">{error}</div>
        ) : filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-dark-text3">No inventory updates found.</div>
        ) : (
          <div className="flex flex-col gap-3 w-full h-full" style={{ minHeight: '100%' }}>
            {filtered.map(({ e, i }) => {
              const active = selected === i;
              const sheetRow = ticketRowMap.get(String(e.ticket_id)) || null;
              return (
                <div key={String(e.ticket_id)} className={`rounded-xl border transition-colors ${active ? "border-indigo-500/30 bg-dark-bg2/40 shadow-sm" : "border-dark-border bg-dark-bg2/20 hover:border-dark-border/80"}`}>
                  <button
                    type="button"
                    onClick={() => toggleRow(i)}
                    className="flex w-full items-center gap-4 px-4 py-3.5 text-left focus:outline-none"
                  >
                    <div className="shrink-0 text-dark-text3 flex items-center justify-center w-5 h-5 rounded-full hover:bg-dark-bg3">
                      {active ? <ChevronDown size={16} className="text-indigo-400" /> : <ChevronRight size={16} />}
                    </div>
                    <div className="flex flex-1 items-center justify-between gap-4 overflow-hidden">
                      <div className="flex flex-col overflow-hidden">
                        <span className="truncate text-[13px] font-semibold text-dark-text">
                          {isBlank(e.from) ? "Inventory Update" : e.from}
                        </span>
                        <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                          {isInventoryDoc(e) && <Paperclip size={11} className="shrink-0 text-emerald-400/80" />}
                          <span className="truncate text-[11px] text-dark-text2">{isBlank(e.subject) ? "—" : e.subject}</span>
                          {e.designer && e.designer !== "Other" && (
                            <span className="inline-flex items-center rounded-full bg-violet-500/15 border border-violet-500/30 px-2 py-0.5 text-[10px] font-semibold text-violet-300 whitespace-nowrap">
                              {e.designer}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {isInventoryDoc(e) && (
                          <span className="hidden md:inline-flex items-center gap-1 rounded-full bg-emerald-600 border border-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                            <Paperclip size={9} /> Inventory
                          </span>
                        )}
                        {e.matched_keywords.length > 0 && (
                          <span
                            className="hidden md:inline-flex items-center gap-1 rounded-full bg-dark-accent border border-dark-accent px-2 py-0.5 text-[10px] font-semibold text-white"
                            title={e.matched_keywords.join(", ")}
                          >
                            <Tag size={9} /> New/Update
                          </span>
                        )}
                        {!isBlank(e.date) && <span className="text-[11px] text-dark-text3 whitespace-nowrap">{fmtDate(e.date)}</span>}
                      </div>
                    </div>
                  </button>

                  {/* Expanded Content */}
                  {active && (
                    <div className="border-t border-dark-border/50 px-5 py-5 bg-dark-bg/20 rounded-b-xl relative">
                      <div className="flex items-start justify-between mb-5">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-400 flex items-center gap-1.5">
                          <Mail size={12} /> {sheetRow ? "Spreadsheet details" : "Email details"}
                        </span>
                        {!String(e.ticket_id).startsWith("zoho:") && (
                          <button
                            type="button"
                            onClick={() => setShowFd(!showFd)}
                            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-semibold transition-all ${showFd ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400" : "bg-dark-bg3 border-dark-border text-dark-text2 hover:bg-dark-bg2 hover:text-dark-text"}`}
                          >
                            <Paperclip size={12} className={showFd ? "text-emerald-400" : "text-emerald-500/70"} />
                            Freshdesk Link Details
                          </button>
                        )}
                      </div>

                      {/* Attachments (from Freshdesk) — always first, same as before */}
                      {!!fd?.attachments?.length && (
                        <div className="mb-5">
                          <div className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-2">Attachments</div>
                          <div className="flex flex-wrap gap-2">
                            {fd.attachments.map((a, k) => (
                              <a key={k} href={a.url} target="_blank" rel="noreferrer" download
                                className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-[11px] font-medium text-indigo-300 hover:bg-indigo-500/20 hover:border-indigo-500/50 transition-colors">
                                <Paperclip size={12} className="shrink-0" />
                                <span className="truncate max-w-[200px]">{a.name}</span>
                                <ExternalLink size={11} className="shrink-0 text-dark-text3" />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}

                      {sheetRow ? (
                        /* Spreadsheet Grid — identical to the original tab */
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-8 gap-y-5">
                          {visibleCols.map((ci) => (
                            <div key={ci} className="flex flex-col">
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-1">{sheetHeaders[ci]}</span>
                              <span className="text-[12px] text-dark-text break-words leading-relaxed">{isBlank(sheetCell(sheetRow, ci)) ? "—" : sheetCell(sheetRow, ci)}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <>
                          {/* Email meta grid (emails not present in the sheet) */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-8 gap-y-5">
                            <div className="flex flex-col">
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-1">From</span>
                              <span className="text-[12px] text-dark-text break-words leading-relaxed">{isBlank(e.from) ? "—" : e.from}</span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-1">Inbox</span>
                              <span className="text-[12px] text-dark-text break-words leading-relaxed">{isBlank(e.to) ? "—" : e.to}</span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-1">Date</span>
                              <span className="text-[12px] text-dark-text break-words leading-relaxed">{isBlank(e.date) ? "—" : e.date}</span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-1">Status</span>
                              <span className="text-[12px] text-dark-text break-words leading-relaxed">{isBlank(e.status) ? "—" : e.status}</span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-1">Attachments</span>
                              <span className="text-[12px] text-dark-text break-words leading-relaxed">
                                {e.has_attachments === true ? "Yes" : e.has_attachments === false ? "No" : "N/A"}
                              </span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-1">Matched keywords</span>
                              <span className="text-[12px] text-dark-text break-words leading-relaxed">
                                {[...(e.inventory_mention ? ["Inventory"] : []), ...e.matched_keywords].join(", ") || "—"}
                              </span>
                            </div>
                          </div>

                          {/* Snippet */}
                          {!isBlank(e.snippet) && (
                            <div className="mt-5">
                              <div className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3 mb-1">Preview</div>
                              <div className="rounded-lg border border-dark-border bg-dark-bg/60 px-4 py-3 text-[12px] leading-relaxed text-dark-text2">
                                {e.snippet}
                              </div>
                            </div>
                          )}
                        </>
                      )}

                      {/* Freshdesk Modal Overlay */}
                      {showFd && (
                        <div
                          className={`fixed inset-0 z-[100] flex items-center justify-center backdrop-blur-sm p-4 sm:p-6 animate-in fade-in duration-200 ${isLight ? "bg-slate-950/35" : "bg-black/60"}`}
                          onClick={() => setShowFd(false)}
                        >
                          <div
                            className={`relative w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-xl border custom-scrollbar animate-in zoom-in-95 duration-200 ${
                              isLight
                                ? "border-emerald-300/70 bg-white text-slate-900 shadow-[0_20px_50px_-10px_rgba(15,23,42,0.35)]"
                                : "border-emerald-500/40 bg-[#12141a] text-dark-text shadow-[0_20px_50px_-10px_rgba(0,0,0,0.9)]"
                            }`}
                            onClick={(ev) => ev.stopPropagation()}
                          >
                            <div className={`sticky top-0 z-10 flex items-center justify-between border-b backdrop-blur-md px-5 py-3 ${
                              isLight ? "border-emerald-200 bg-white/95" : "border-emerald-500/20 bg-[#12141a]/95"
                            }`}>
                              <div className="flex items-center gap-2">
                                <Paperclip size={14} className="text-emerald-400" />
                                <span className={`text-[11px] font-bold uppercase tracking-wider ${isLight ? "text-emerald-700" : "text-emerald-300"}`}>Freshdesk detail</span>
                              </div>
                              <button onClick={() => setShowFd(false)} className={`p-1 rounded transition-colors ${isLight ? "text-slate-500 hover:text-slate-900 hover:bg-slate-100" : "text-dark-text3 hover:text-dark-text hover:bg-dark-bg3"}`}>
                                <ChevronDown size={14} className="rotate-180" />
                              </button>
                            </div>
                            <div className="p-5">
                            {(<PageLoadingBoundary loading={fdLoading} compact skeleton={<PageSkeleton name="Freshdesk conversation"><div className="space-y-5"><SkBlock width="70%" height={18} /><div className="flex gap-4"><SkBlock width={130} height={11} /><SkBlock width={70} height={20} /></div>{[0, 1].map(row => <div key={row} className="space-y-3 rounded-lg border border-dark-border p-4"><SkBlock width="40%" height={10} /><SkBlock width="96%" height={10} /><SkBlock width="85%" height={10} /><SkBlock width="60%" height={10} /></div>)}</div></PageSkeleton>}>{fdLoading ? null : !fd ? (
                              <div className="text-xs text-slate-500 dark:text-dark-text3">No Freshdesk ticket linked for this row.</div>
                            ) : fd.error ? (
                              <div className="text-xs text-amber-400">{fd.error}</div>
                            ) : (
                              <div className="space-y-5">
                                <div className="flex flex-col gap-2">
                                  {fd.subject && <span className={`font-semibold text-[14px] leading-tight ${isLight ? "text-slate-950" : "text-dark-text"}`}>{fd.subject}</span>}
                                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]">
                                    {fd.requester && <span className={isLight ? "text-slate-500" : "text-dark-text3"}>from <span className={isLight ? "text-slate-700" : "text-dark-text2"}>{fd.requester}</span></span>}
                                    {fd.status && <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${isLight ? "bg-emerald-100 text-emerald-700" : "bg-emerald-500/20 text-emerald-300"}`}>{fd.status}</span>}
                                    {fd.created_at && <span className={isLight ? "text-slate-500" : "text-dark-text3"}>{fd.created_at}</span>}
                                  </div>
                                </div>
                                {fdMessages.length === 0 ? (
                                  <div className="text-[11px] text-slate-500 dark:text-dark-text3">No message content.</div>
                                ) : (
                                  <div className="space-y-3">
                                    {fdMessages.map((msg, k) => (
                                      <div key={k} className={`rounded-lg border px-4 py-3 ${isLight ? "border-slate-200 bg-slate-50" : "border-dark-border bg-dark-bg/60"}`}>
                                        {(msg.from || msg.created_at) && (
                                          <div className={`mb-2 flex items-center justify-between gap-2 text-[10px] border-b pb-2 ${isLight ? "text-slate-500 border-slate-200" : "text-dark-text3 border-dark-border"}`}>
                                            {msg.from ? <span className={`font-semibold truncate ${isLight ? "text-slate-700" : "text-dark-text2"}`}>{msg.from}</span> : <span />}
                                            {msg.created_at && <span className="whitespace-nowrap">{msg.created_at}</span>}
                                          </div>
                                        )}
                                        <div className={`${FD_EMAIL_CLASS} ${isLight ? "text-slate-700" : "text-dark-text2"}`} dangerouslySetInnerHTML={{ __html: msg.html }} />
                                        {!!msg.attachments?.length && (
                                          <div className={`flex flex-wrap gap-2 mt-3 pt-2 border-t ${isLight ? "border-slate-200" : "border-dark-border/40"}`}>
                                            {msg.attachments.map((a, m) => (
                                              <a key={m} href={a.url} target="_blank" rel="noreferrer"
                                                className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[10px] transition-colors ${isLight ? "border-slate-200 bg-white text-indigo-600 hover:bg-slate-100" : "border-dark-border bg-dark-bg3 text-indigo-300 hover:bg-dark-bg2"}`}>
                                                <Paperclip size={10} /> <span className="truncate max-w-[150px]">{a.name}</span>
                                              </a>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                    {((fd.conversations?.length ?? 0) + 1) > fdMessages.length && (
                                      <div className={`px-1 text-[10px] italic ${isLight ? "text-slate-500" : "text-dark-text3"}`}>
                                        Older / automated messages hidden for a cleaner view.
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}</PageLoadingBoundary>)}
                          </div>
                        </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}</PageLoadingBoundary>)}
      </div>
    </div>
</PageLoadingBoundary>
  );
}
