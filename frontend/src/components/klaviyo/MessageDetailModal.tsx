import ProductErrorDetailModal from "../products/ProductErrorDetailModal";
import { NotesBox } from "../task_management/popup/TaskPopup";
import { useEscapeLayer } from "../task_management/escape";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import { ChevronLeft, ChevronRight } from "lucide-react";
/* ─────────────────────────────────────────────────────────────────────────────
   Email Marketing & Klaviyo — row detail modal
   ───────────────────────────────────────────────────────────────────────────
   Every row in the Message Performance Log opens this. Three tabs, in the
   order the dashboard is read in:

     Overview   the numbers, as tiles, plus the daily curve
     Info       what the thing IS — type, status, dates, subject, source
     Activity   what HAPPENED — a dated feed of every send day, and, for a
                flow or a grouped campaign, each email inside it

   The point of the dashboard (per the brief) is: a number looks good, so
   WHICH email did that? Overview answers "how much", Activity answers "which
   email, on which day" — which is why the creative is clickable throughout
   and opens the shared Lightbox rather than a bare `<img>`.
   ────────────────────────────────────────────────────────────────────────── */

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Activity as ActivityIcon,
  CalendarDays,
  DollarSign,
  Info,
  LayoutGrid,
  Mail,
  MailOpen,
  MousePointerClick,
  RotateCcw,
  Send,
  X,
} from "lucide-react";
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import { Lightbox, RateCell, StatTile, StatusChip, TabBar, Tag, TAG_TONE, type TagTone, TONES, TypeChip } from "./ui";
import { RESIZE_HANDLES, useResizableDialog } from "../customer-master/useResizableDialog";

export type DetailDaily = { date: string; delivered: number; opened: number; clicked: number; revenue: number };

export type DetailChild = {
  message_name: string;
  attribute_name?: string;
  message_type?: string;
  subject_line?: string;
  status?: string | null;
  preview_image?: string | null;
  delivered: number;
  opened?: number;
  clicked?: number;
  revenue_generated: number;
  open_rate_pct?: number | null;
  click_rate_pct?: number | null;
  last_date?: string;
  campaign_send_date?: string | null;
};

export type DetailRow = {
  title: string;
  attribute_name?: string;
  message_name?: string;
  message_type?: string;
  subject_line?: string;
  status?: string | null;
  preview_image?: string | null;
  source?: string;
  delivered: number;
  opened?: number;
  clicked?: number;
  unsubscribed?: number;
  revenue_generated: number;
  bounced?: number;
  spam_complaints?: number;
  skipped_sends?: number;
  orders_driven?: number;
  aov?: number;
  open_rate_pct?: number | null;
  click_rate_pct?: number | null;
  unsubscribe_rate_pct?: number | null;
  first_date?: string;
  last_date?: string;
  campaign_send_date?: string | null;
  scheduled_date?: string | null;
  channel?: string | null;
  top_styles?: string | null;
  dailyData?: DetailDaily[];
  children?: DetailChild[];
  /** Anything the sheet carries that this modal has no named field for. */
  extra?: Record<string, string | number | null | undefined>;
};

export function messageDetailKey(row: DetailRow): string {
  return JSON.stringify([row.source || "", row.attribute_name || "", row.message_name || row.title, row.message_type || "", row.campaign_send_date || row.scheduled_date || ""]);
}

type TabKey = "overview" | "info" | "activity";

const TABS: { key: TabKey; label: string; icon: React.ComponentType<{ size?: number | string; className?: string }> }[] = [
  { key: "overview", label: "Overview", icon: LayoutGrid },
  { key: "info",     label: "Info",     icon: Info },
  { key: "activity", label: "Activity", icon: ActivityIcon },
];

const fmtNum = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? "—" : Math.round(n).toLocaleString("en-US");

const fmtMoney = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? "—" : "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-05-31" → "May 31". Raw ISO dates on an axis are unreadable at 9px
 *  and, at 90 points, collide into a grey smear. */
function fmtShortDate(d: string | null | undefined): string {
  const m = String(d ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${MONTHS[parseInt(m[2], 10) - 1] ?? "?"} ${parseInt(m[3], 10)}` : String(d ?? "");
}

/* ── Why a message went out ───────────────────────────────────────────────
   Klaviyo's API carries no description field, so this is DERIVED from the
   flow's own name against the standard Klaviyo automation types — not
   invented data, and not an AI guess.

   It returns null when nothing matches, and that is the important half: a
   wrong explanation of why a customer was emailed is worse than no
   explanation, so an unrecognised flow simply gets no description rather
   than the closest-sounding one.

   Campaigns are excluded on purpose. A campaign is a one-off blast a human
   scheduled — there is no trigger to describe, and its subject line already
   says what it was about. */
const FLOW_TRIGGERS: { match: RegExp; text: string }[] = [
  { match: /abandon(ed)?.?(checkout|cart)/i,
    text: "Sent automatically after a customer added items to their cart or started checkout and did not complete the order." },
  { match: /browse.?abandon/i,
    text: "Sent automatically after a customer viewed a product but left without adding it to their cart." },
  { match: /back.?in.?stock|restock/i,
    text: "Sent automatically when a product a customer asked to be notified about came back into stock." },
  { match: /welcome|subscrib/i,
    text: "Sent automatically when someone joined the email list — the introduction series for a new subscriber." },
  { match: /win.?back|lapsed|re.?engage/i,
    text: "Sent automatically to a customer who has not bought or engaged for a while, to bring them back." },
  { match: /post.?purchase|thank.?you.?for.?your.?order|order.?follow/i,
    text: "Sent automatically after a customer completed an order — follow-up, care instructions or a review request." },
  { match: /birthday|anniversary/i,
    text: "Sent automatically on a date tied to the customer — their birthday or the anniversary of joining." },
  { match: /price.?drop/i,
    text: "Sent automatically when a product the customer showed interest in dropped in price." },
  { match: /review|feedback/i,
    text: "Sent automatically after delivery to ask the customer for a product review." },
  { match: /active.?on.?site/i,
    text: "Sent automatically when a known customer became active on the site again." },
];

function describeTrigger(row: DetailRow): string | null {
  if (String(row.message_type || "").toLowerCase() !== "flow") return null;
  const name = `${row.attribute_name || ""} ${row.message_name || ""} ${row.title || ""}`;
  return FLOW_TRIGGERS.find(t => t.match.test(name))?.text ?? null;
}

/** 121701 → "122K". A y-axis 46px wide cannot hold "121,701", and the
 *  tooltip carries the exact figure anyway. */
function compact(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${(n / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1)}M`;
  if (a >= 1_000) return `${(n / 1_000).toFixed(a >= 10_000 ? 0 : 1)}K`;
  return String(Math.round(n));
}

function fmtDate(d: string | null | undefined): string {
  if (!d || d === "—") return "—";
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(d);
  return `${MONTHS[parseInt(m[2], 10) - 1] ?? "?"} ${parseInt(m[3], 10)}, ${m[1]}`;
}

export default function MessageDetailModal({ row, onClose, canUseFeature, canEdit = false, selectedTab, onTabChange, position = 1, total = 1, onPrevious, onNext }: {
  row: DetailRow;
  canEdit?: boolean; selectedTab?: string; onTabChange?: (tab: string) => void; position?: number; total?: number; onPrevious?: () => void; onNext?: () => void;
  onClose: () => void;
  canUseFeature?: (name: string) => boolean;
}) {
  const [messageNotes, setMessageNotes] = useUserPreferenceState<Record<string, string>>("klaviyo.messageNotes", {}, canEdit);
  const recordKey = messageDetailKey(row);
  const [lightbox, setLightbox] = useState<{ src: string; title: string; subtitle?: string; sourceTab?: TabKey } | null>(null);
  const accessRef = useRef(canUseFeature);
  accessRef.current = canUseFeature;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const canDetails = canUseFeature?.("details") !== false;
  const canImage = canDetails && canUseFeature?.("detail_image") !== false;
  const permittedTabs = TABS.filter(item => canDetails && canUseFeature?.(`detail_${item.key}`) !== false);
  const canNow = (name: string) => mountedRef.current && accessRef.current?.("details") !== false && accessRef.current?.(name) !== false;
  const lightboxAllowed = canImage && (!lightbox?.sourceTab || permittedTabs.some(item => item.key === lightbox.sourceTab));
  const openImage = (image: NonNullable<typeof lightbox>) => {
    if (!canNow("detail_image") || (image.sourceTab && !canNow(`detail_${image.sourceTab}`))) return;
    setLightbox(image);
  };
  useEffect(() => {
    if (!lightboxAllowed) setLightbox(null);
  }, [lightboxAllowed]);
  useEscapeLayer(() => setLightbox(null), Boolean(lightbox && lightboxAllowed));
  const daily = useMemo(
    () => [...(row.dailyData ?? [])].sort((a, b) => a.date.localeCompare(b.date)),
    [row.dailyData],
  );

  /* The activity feed. Only days that actually did something get an entry —
     a flow with 90 days of zeroes would otherwise bury the two days that
     matter under 88 empty rows. Newest first. */
  const feed = useMemo(
    () => daily.filter(d => d.delivered > 0 || d.opened > 0 || d.clicked > 0 || d.revenue > 0).reverse(),
    [daily],
  );

  const openRate = row.open_rate_pct ?? (row.delivered > 0 && row.opened != null ? (row.opened / row.delivered) * 100 : null);
  const clickRate = row.click_rate_pct ?? (row.delivered > 0 && row.clicked != null ? (row.clicked / row.delivered) * 100 : null);
  const children = row.children ?? [];

  /* Null for a campaign, and null for a flow whose name matches nothing —
     see `describeTrigger`. The sections that use it are conditional. */
  const trigger = useMemo(() => describeTrigger(row), [row]);
  const preview = row.preview_image;

  /* The scrim and the dialog are both pinned BETWEEN the rails, not to the
     viewport — `Layout` and `PanelHost` publish their live widths as CSS
     variables on <html>, and the W List dialogs read them exactly like this.
     Without it, the dim sheet covers the department rail the user just asked
     to keep, and the "centred" dialog sits off-centre by half a rail. */
  if (!canDetails) return null;
  return <>
    <ProductErrorDetailModal issueKey={`klaviyo:${recordKey}`} title={row.title} content="" contextLabel="Klaviyo message" canEdit={canEdit} onClose={onClose}
      layoutKey="klaviyo.messageModal.sections.v1" sizeStorageKey="tdo.klaviyo.messageDialogSize.v4" variant="task" selectedTab={selectedTab} onSelectedTabChange={onTabChange}
      badge={<div className="flex flex-wrap items-center gap-2">{canImage && preview && <button type="button" aria-label={`Preview ${row.title}`} onClick={() => openImage({ src: preview, title: row.title, subtitle: row.subject_line })} className="h-9 w-7 overflow-hidden rounded border border-dark-border"><img src={preview} alt="" className="h-full w-full object-cover object-top" /></button>}{row.message_type && <TypeChip type={row.message_type} />}<StatusChip status={row.status || (row.delivered > 0 ? "Sent" : "Draft")} />{row.source && <Tag label={row.source} tone="sky" />}</div>}
      navigation={<div className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg"><button type="button" aria-label="Previous Klaviyo message" disabled={!onPrevious} onClick={onPrevious} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button><span className="min-w-8 border-x border-dark-border px-2 text-center text-[11px] text-dark-text3" title={`${position} of ${total}`}>{position}</span><button type="button" aria-label="Next Klaviyo message" disabled={!onNext} onClick={onNext} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button></div>}
      extraTabs={permittedTabs.map(item => ({ key: item.key, label: item.label, icon: <item.icon size={14} /> }))}
      renderExtraTab={section => permittedTabs.some(item => item.key === section) ? <>
            {section === "overview" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <StatTile icon={Send} label="Delivered" value={fmtNum(row.delivered)} tone="indigo"
                    trend={daily.map(d => d.delivered)} />
                  <StatTile icon={DollarSign} label="Revenue" value={fmtMoney(row.revenue_generated)} tone="emerald"
                    trend={daily.map(d => d.revenue)} />
                  <StatTile icon={MailOpen} label="Open rate" value={openRate != null ? `${openRate.toFixed(1)}%` : "—"}
                    sub={row.opened != null ? `${fmtNum(row.opened)} opens` : undefined} tone="cyan"
                    trend={daily.map(d => d.opened)} />
                  <StatTile icon={MousePointerClick} label="Click rate" value={clickRate != null ? `${clickRate.toFixed(1)}%` : "—"}
                    sub={row.clicked != null ? `${fmtNum(row.clicked)} clicks` : undefined} tone="amber"
                    trend={daily.map(d => d.clicked)} />
                </div>

                {/* Health numbers live in their own section, away from the four
                    headline tiles: these are numbers you want to be ZERO, not
                    numbers you want to be big, and mixing the two teaches the
                    wrong reading. */}
                <Section title="Deliverability & list health" tone="rose">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                    <FieldCard label="Bounced" tone="rose" value={fmtNum(row.bounced)} />
                    <FieldCard label="Spam" tone="rose" value={fmtNum(row.spam_complaints)} />
                    <FieldCard label="Skipped" tone="amber" value={fmtNum(row.skipped_sends)} />
                    <FieldCard label="Unsubscribed" tone="rose" value={fmtNum(row.unsubscribed)} />
                    <div className="rounded-md border border-slate-200/90 bg-slate-50/50 px-2.5 py-2 dark:border-dark-border dark:bg-dark-bg3/25">
                      <Tag label="Unsub rate" tone="rose" size="xs" />
                      <div className="mt-1.5"><RateCell pct={row.unsubscribe_rate_pct} tone="rose" max={5} digits={2} /></div>
                    </div>
                  </div>
                </Section>

                {(row.orders_driven != null || row.aov != null) && (
                  <Section title="Commerce" tone="emerald">
                    <div className="grid grid-cols-2 gap-3">
                      <FieldCard label="Orders driven" tone="emerald" value={fmtNum(row.orders_driven)} />
                      <FieldCard label="AOV" tone="emerald" value={fmtMoney(row.aov)} />
                    </div>
                  </Section>
                )}

                {daily.length > 1 && (
                  <Section
                    title="Daily curve"
                    tone="indigo"
                    action={<span className="text-[10px] text-slate-400 dark:text-dark-text3">Delivered, opened and clicked per day</span>}
                  >
                    {/* One y-scale, three counts. Revenue is deliberately NOT
                        put on a second axis here — it has its own tile above. */}
                    <div className="h-52">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={daily} margin={{ top: 10, right: 12, left: -18, bottom: 0 }}>
                          <defs>
                            {/* A soft fill under the delivered line instead of
                                a flat wash — it gives the series weight at the
                                baseline and fades out, so the two thin lines
                                above it stay the things you read. */}
                            <linearGradient id="klv-delivered" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor={TONES.indigo.stroke} stopOpacity={0.28} />
                              <stop offset="100%" stopColor={TONES.indigo.stroke} stopOpacity={0.02} />
                            </linearGradient>
                          </defs>

                          {/* Horizontal rules only. Vertical gridlines on a
                              dated x-axis read as bars that are not there. */}
                          <CartesianGrid horizontal vertical={false} stroke="rgb(var(--chart-grid))" strokeOpacity={0.5} />
                          <XAxis
                            dataKey="date"
                            tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }}
                            tickLine={false}
                            axisLine={false}
                            minTickGap={28}
                            tickFormatter={(d: string) => fmtShortDate(d)}
                          />
                          <YAxis
                            tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }}
                            tickLine={false}
                            axisLine={false}
                            width={46}
                            tickFormatter={compact}
                          />
                          {/* A crosshair, because an HTML chart IS interactive
                              and a line chart without one makes you guess
                              which day you are looking at. */}
                          <Tooltip
                            cursor={{ stroke: "rgb(var(--chart-axis))", strokeWidth: 1, strokeDasharray: "3 3" }}
                            contentStyle={{
                              background: "rgb(var(--chart-tooltip))",
                              border: "1px solid rgb(var(--border-light))",
                              borderRadius: 8,
                              fontSize: 11,
                              padding: "6px 10px",
                              boxShadow: "0 12px 32px rgba(2,6,23,0.25)",
                            }}
                            labelStyle={{ color: "rgb(var(--text-secondary))", fontSize: 10, marginBottom: 2 }}
                            labelFormatter={(d: string) => fmtDate(d)}
                            formatter={(v: number, n: string) => [fmtNum(v), n]}
                          />
                          <Area
                            type="monotone"
                            dataKey="delivered"
                            name="Delivered"
                            stroke={TONES.indigo.stroke}
                            strokeWidth={2}
                            fill="url(#klv-delivered)"
                            activeDot={{ r: 4, strokeWidth: 2, stroke: "rgb(var(--bg2))" }}
                          />
                          {/* 2px lines, no per-point dots — a dot on every one
                              of 90 days is noise. The active dot on hover is
                              the one that matters, and its surface-coloured
                              ring keeps it legible where lines overlap. */}
                          <Line type="monotone" dataKey="opened" name="Opened" stroke={TONES.cyan.stroke} strokeWidth={2} dot={false}
                            activeDot={{ r: 4, strokeWidth: 2, stroke: "rgb(var(--bg2))" }} />
                          <Line type="monotone" dataKey="clicked" name="Clicked" stroke={TONES.amber.stroke} strokeWidth={2} dot={false}
                            activeDot={{ r: 4, strokeWidth: 2, stroke: "rgb(var(--bg2))" }} />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                    {/* Three series, so a legend is always present — identity
                        is never carried by colour alone. */}
                    <div className="mt-2 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-2 dark:border-dark-border/50">
                      {([["Delivered", "indigo"], ["Opened", "cyan"], ["Clicked", "amber"]] as const).map(([l, t]) => (
                        <span key={l} className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-slate-500 dark:text-dark-text2">
                          <span className="h-[3px] w-4 rounded-full" style={{ background: TONES[t].stroke }} />
                          {l}
                        </span>
                      ))}
                    </div>
                  </Section>
                )}
              </div>
            )}

            {section === "info" && (
              <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
                {/* What this message IS. Every section below hides itself
                    when it has nothing to say, so the tab's length is the
                    amount of real information about this row — a synced
                    Klaviyo campaign fills all four, a row typed into a
                    store sheet may fill one. Better a short honest tab than
                    a full-looking one made of "Not set". */}
                {trigger && (
                  <Section compact className="lg:col-span-2" title="Why this was sent" tone="violet">
                    <p className="text-[12.5px] leading-relaxed text-slate-700 dark:text-dark-text2">{trigger}</p>
                  </Section>
                )}

                <FieldSection title="Identity" tone="indigo" cols={1} fields={[
                  { label: "Name", value: row.message_name || row.title },
                  { label: "Attribute / group", value: row.attribute_name },
                  { label: "Subject line", value: row.subject_line },
                  { label: "Type", value: row.message_type, tone: "violet" },
                  { label: "Channel", value: row.channel || "Email", tone: "violet" },
                  { label: "Status", value: row.status || (row.delivered > 0 ? "Sent" : "Draft"), tone: "teal" },
                  { label: "Source", value: row.source, tone: "sky" },
                ]} />

                <FieldSection title="Dates" tone="sky" cols={1} fields={[
                  { label: "Send date", value: fmtDate(row.campaign_send_date || row.last_date), tone: "sky" },
                  { label: "Scheduled", value: fmtDate(row.scheduled_date), tone: "sky" },
                  { label: "First in range", value: fmtDate(row.first_date), tone: "sky" },
                  { label: "Last in range", value: fmtDate(row.last_date), tone: "sky" },
                  { label: "Active days", value: feed.length ? String(feed.length) : "", tone: "sky" },
                ]} />

                <FieldSection className="lg:col-span-2" title="Totals in range" tone="emerald" cols={4} fields={[
                  { label: "Delivered", value: fmtNum(row.delivered), tone: "indigo" },
                  { label: "Opened", value: fmtNum(row.opened), tone: "cyan" },
                  { label: "Clicked", value: fmtNum(row.clicked), tone: "cyan" },
                  { label: "Unsubscribed", value: fmtNum(row.unsubscribed), tone: "rose" },
                  { label: "Revenue", value: fmtMoney(row.revenue_generated), tone: "emerald" },
                  { label: "Orders", value: fmtNum(row.orders_driven), tone: "emerald" },
                  { label: "AOV", value: fmtMoney(row.aov), tone: "emerald" },
                  { label: "Top styles", value: row.top_styles },
                ]} />

                <FieldSection
                  className="lg:col-span-2" cols={3}
                  title="Additional sheet columns"
                  tone="slate"
                  fields={Object.entries(row.extra ?? {}).map(([k, v]) => ({
                    label: k.replace(/_/g, " "),
                    value: v == null || v === "" ? "" : String(v),
                  }))}
                />
              </div>
            )}

            {section === "activity" && (
              <div className="space-y-4">
                {/* ── What the email actually WAS ────────────────────────
                    Above the counts, because a feed of delivered/opened/
                    clicked answers "how much" and never "about what" — and
                    the whole point of this dashboard is: this number looks
                    good, so which email did it and what did it say?

                    The subject gets display treatment rather than a field
                    row: it is the one piece of human language on the tab, so
                    it is allowed to be the largest thing on it. The trigger
                    line below is derived from the flow name and is omitted
                    entirely for an unrecognised flow. */}
                {(row.subject_line || trigger) && (
                  <Section title="What this email said" tone="amber">
                    {row.subject_line && (
                      <p className="text-[15px] font-medium leading-snug text-slate-800 dark:text-dark-text">
                        {row.subject_line}
                      </p>
                    )}
                    {trigger && (
                      <p className={`max-w-[68ch] text-[12.5px] leading-relaxed text-slate-500 dark:text-dark-text2 ${
                        row.subject_line ? "mt-2.5 border-t border-slate-100 pt-2.5 dark:border-dark-border/50" : ""
                      }`}>
                        {trigger}
                      </p>
                    )}
                  </Section>
                )}

                {children.length > 0 && (
                  <Section
                    title={`Emails in this ${String(row.message_type || "group").toLowerCase() === "flow" ? "flow" : "group"}`}
                    tone="violet"
                    action={<span className="text-[10px] font-medium uppercase tracking-[0.07em] text-slate-400 dark:text-dark-text3">{children.length} total</span>}
                  >
                    {/* Hairline rows, no boxes — and the metric names said
                        ONCE, in a header row, instead of being repeated
                        beside every figure on every line. */}
                    <div className={`${CHILD_GRID} hidden border-b border-slate-200 px-1 pb-2.5 sm:grid dark:border-dark-border`}>
                      <span />
                      <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-slate-400 dark:text-dark-text3">
                        Email
                      </span>
                      <Tag label="Delivered" tone="indigo" size="xs" className="justify-self-center" />
                      <Tag label="Open" tone="cyan" size="xs" className="justify-self-center" />
                      <Tag label="Click" tone="amber" size="xs" className="justify-self-center" />
                      <Tag label="Revenue" tone="emerald" size="xs" className="justify-self-center" />
                      <Tag label="Status" tone="teal" size="xs" className="justify-self-center" />
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-dark-border/50">
                      {children.map((c, i) => (
                        <div
                          key={`${c.message_name}-${i}`}
                          className={`${CHILD_GRID} group items-center px-1 py-3`}
                        >
                          {c.preview_image ? (
                            <button
                              type="button"
                              disabled={!canImage}
                              onClick={() => openImage({ src: c.preview_image!, title: c.message_name, subtitle: c.subject_line, sourceTab: "activity" })}
                              title="Enlarge creative"
                              className="h-[50px] w-[34px] shrink-0 cursor-zoom-in overflow-hidden rounded bg-slate-100 ring-1 ring-slate-200 transition-all duration-150 hover:ring-2 hover:ring-indigo-400/70 dark:bg-dark-bg3 dark:ring-dark-border"
                            >
                              <img src={c.preview_image} alt="" className="h-full w-full object-cover object-top" />
                            </button>
                          ) : (
                            <div className="flex h-[50px] w-[34px] shrink-0 items-center justify-center rounded bg-slate-100 ring-1 ring-slate-200 dark:bg-dark-bg3 dark:ring-dark-border">
                              <Mail size={11} className="text-slate-400 dark:text-dark-text3" />
                            </div>
                          )}

                          <div className="min-w-0 text-left">
                            <div className="truncate text-[12.5px] font-medium text-slate-800 dark:text-dark-text" title={c.message_name}>
                              {c.message_name}
                            </div>
                            {/* Subject AND date, not one or the other. The
                                old version showed the date only when there
                                was no subject, so any email with a subject
                                silently lost its send date. */}
                            <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-dark-text3" title={c.subject_line || undefined}>
                              {c.subject_line}
                              {c.subject_line && <span className="px-1.5 text-slate-300 dark:text-dark-border2">/</span>}
                              <span className="tabular-nums">{fmtDate(c.campaign_send_date || c.last_date)}</span>
                            </div>
                          </div>

                          <FeedCell value={fmtNum(c.delivered ?? 0)} zero={!c.delivered} />
                          <FeedCell value={c.open_rate_pct != null ? `${c.open_rate_pct.toFixed(1)}%` : null} tone="cyan" zero={c.open_rate_pct === 0} />
                          <FeedCell value={c.click_rate_pct != null ? `${c.click_rate_pct.toFixed(1)}%` : null} tone="amber" zero={c.click_rate_pct === 0} />
                          <FeedCell value={fmtMoney(c.revenue_generated ?? 0)} tone="emerald" zero={!c.revenue_generated} />

                          <span className="justify-self-center">
                            <StatusChip status={c.status || (c.delivered > 0 ? "Sent" : "Draft")} />
                          </span>
                        </div>
                      ))}
                    </div>
                  </Section>
                )}

                <Section
                  title="Send activity"
                  tone="cyan"
                  action={
                    <span className="text-[10px] font-medium uppercase tracking-[0.07em] text-slate-400 dark:text-dark-text3">
                      {feed.length ? `${feed.length} active day${feed.length === 1 ? "" : "s"} · newest first` : "nothing in this range"}
                    </span>
                  }
                >
                  {feed.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 py-10 text-center">
                      <ActivityIcon size={20} className="text-slate-300 dark:text-dark-text3" />
                      <p className="max-w-[44ch] text-[11.5px] leading-relaxed text-slate-400 dark:text-dark-text3">
                        No sends, opens, clicks or revenue recorded in the selected date range.
                      </p>
                    </div>
                  ) : (
                    /* ── A table, not a list of labelled pairs ──────────
                       Every row used to carry its own DELIVERED / OPENED /
                       CLICKED / OPEN % captions, so twenty days meant eighty
                       repeated labels — and because a row only showed the
                       columns it happened to have, the figures never lined
                       up underneath each other.

                       The labels are said ONCE now, as pills in a header
                       row, and every day renders the same five fixed
                       columns whether it has a value or not. A missing
                       value is an em dash holding its place, which is what
                       lets the eye run straight down a column. */
                    <div className="-mx-1 overflow-x-auto">
                      <div className="min-w-[520px]">
                        <div className={`${FEED_GRID} border-b border-slate-200 px-1 pb-2.5 dark:border-dark-border`}>
                          <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-slate-400 dark:text-dark-text3">
                            Date
                          </span>
                          {/* `justify-self-center` so each pill sits on the
                              same axis as the figures it labels. Left-aligned
                              pills above right-aligned numbers was the whole
                              reason nothing read as a column. */}
                          <Tag label="Delivered" tone="indigo" size="xs" className="justify-self-center" />
                          <Tag label="Opened" tone="cyan" size="xs" className="justify-self-center" />
                          <Tag label="Clicked" tone="amber" size="xs" className="justify-self-center" />
                          <Tag label="Open %" tone="cyan" size="xs" className="justify-self-center" />
                          <Tag label="Revenue" tone="emerald" size="xs" className="justify-self-center" />
                        </div>

                        <ol className="relative">
                          {/* One continuous rail behind the markers reads as
                              a single timeline; a border per row does not. */}
                          <span className="absolute bottom-3 left-[3px] top-3 w-px bg-slate-200 dark:bg-dark-border" aria-hidden="true" />
                          {feed.map(d => (
                            <li
                              key={d.date}
                              className={`${FEED_GRID} border-b border-slate-100 px-1 py-2.5 last:border-b-0 dark:border-dark-border/50`}
                            >
                              <span className="flex items-center gap-3">
                                {/* A small square, not a filled dot — the
                                    same rectangular language as every other
                                    marker here, and it reads as a tick on a
                                    scale rather than a bullet point. */}
                                <span
                                  className="relative z-10 h-[7px] w-[7px] shrink-0 rotate-45 rounded-[1px] bg-white ring-[1.5px] ring-cyan-400 dark:bg-dark-bg2"
                                  aria-hidden="true"
                                />
                                <span className="truncate text-[12px] font-semibold tabular-nums text-slate-700 dark:text-dark-text">
                                  {fmtDate(d.date)}
                                </span>
                              </span>
                              <FeedCell value={String(d.delivered ?? 0)} zero={!d.delivered} />
                              <FeedCell value={String(d.opened ?? 0)} tone="cyan" zero={!d.opened} />
                              <FeedCell value={String(d.clicked ?? 0)} tone="amber" zero={!d.clicked} />
                              {/* A rate needs a denominator. No sends that
                                  day means the rate is undefined, not 0%. */}
                              <FeedCell
                                value={d.delivered > 0 ? `${((d.opened / d.delivered) * 100).toFixed(1)}%` : null}
                                tone="cyan"
                                zero={d.delivered > 0 && !d.opened}
                              />
                              <FeedCell value={fmtMoney(d.revenue ?? 0)} tone="emerald" zero={!d.revenue} />
                            </li>
                          ))}
                        </ol>

                        {/* Only for a SINGLE message, where the subject is the
                            same on every day of the feed. A group aggregates
                            several emails into one daily series, so no one
                            subject belongs to a given day — printing one
                            would attribute it to the wrong email. */}
                        {children.length === 0 && row.subject_line && (
                          <p className="truncate px-1 pt-2 text-[11px] text-slate-400 dark:text-dark-text3" title={row.subject_line}>
                            All days above: {row.subject_line}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </Section>
              </div>
            )}

        {section === "overview" && <div className="mt-4 border-t border-dark-border pt-4"><NotesBox value={messageNotes[recordKey] || ""} disabled={!canEdit} label={`Notes for ${row.title}`} onSave={async text => { if (!canEdit) return false; setMessageNotes(previous => ({ ...previous, [recordKey]: text })); return true; }} /></div>}
      </> : null} />
    {lightbox && lightboxAllowed && <Lightbox zIndex={10020} src={lightbox.src} title={lightbox.title} subtitle={lightbox.subtitle} onClose={() => setLightbox(null)} />}
  </>;

}

/* One template, used by the Send-activity header row and every day row —
   which is the only way the two can be guaranteed to line up. */
/* ── Why every track here is a FIXED width ───────────────────────────────
   The header row and the body rows are separate grid CONTAINERS — CSS Grid
   only aligns tracks inside one container, so a `1fr` or an `auto` track
   resolves independently in each. The trailing track used to be `auto`: in
   the header it held an empty span and collapsed to 0px, in every body row
   it held a status chip and took ~70px. That 70px difference pushed all
   four metric columns left of their own headers, which is exactly the
   misalignment in the screenshot.

   So: one flexible track (the name, which must absorb the slack) and every
   other track pinned. Identical fixed totals in both containers means the
   single `1fr` resolves to the same width in both, and the columns line up
   by construction rather than by luck. */
const CHILD_GRID = "grid grid-cols-[34px_minmax(0,1fr)_repeat(4,84px)_76px] gap-x-3";

const FEED_GRID = "grid grid-cols-[minmax(0,1fr)_repeat(5,88px)] items-center gap-x-3";

/** One figure in the feed.
 *
 *  ZERO IS A VALUE. The first version of this passed `x > 0 ? fmt(x) : null`
 *  at every call site, so a day that delivered 2 and got 0 clicks rendered
 *  the clicks as an em dash — and a feed of real data came out as a field of
 *  dashes that looked broken and empty. "0 clicks" and "no data for clicks"
 *  are different facts and must not share a glyph.
 *
 *  So: a real 0 prints "0", dimmed, because it is true but not interesting.
 *  The em dash is reserved for genuinely absent values — a store sheet that
 *  has no such column at all. Either way the cell HOLDS its column, so the
 *  eye can run straight down. */
function FeedCell({
  value,
  tone = "slate",
  zero = false,
}: {
  value: string | null;
  tone?: TagTone;
  /** true when the underlying number really is 0, rather than missing. */
  zero?: boolean;
}) {
  if (value == null) {
    return <span className="text-center text-[12px] text-slate-300 dark:text-dark-border2">—</span>;
  }
  if (zero) {
    return <span className="text-center text-[12.5px] font-medium tabular-nums text-slate-400 dark:text-dark-text3">{value}</span>;
  }
  const ink = tone === "slate" ? "text-slate-700 dark:text-dark-text" : (TAG_TONE[tone]?.ink ?? "");
  return <span className={`text-center text-[12.5px] font-semibold tabular-nums ${ink}`}>{value}</span>;
}

/* ── Small pieces ───────────────────────────────────────────────────────────

   `Section` and `FieldCard` are the W List Customer Info tab's own shape,
   rebuilt here: a white card whose title is a COLOURED `ColumnPill` sitting
   at its top-left, holding a grid of field cards — each one a bordered box
   with its own small coloured pill label and the value in plain ink beneath.

   The colour is not decoration. A pill's tone says what KIND of field it is
   (identity, money, engagement, health, time), so a section can be skimmed
   by colour before it is read. `ColumnPill` is the app's shared plate, so
   these labels are the same object as the table's column headers. */

function Section({
  title,
  tone = "indigo",
  action,
  children,
  compact = false,
  className = "",
}: {
  compact?: boolean; className?: string;
  title: string;
  tone?: TagTone;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const t = TAG_TONE[tone] ?? TAG_TONE.slate;
  return (
    /* One hairline border, one soft shadow, 8px radius — the register's
       ceiling. The colour arrives as a 2px rule down the LEFT EDGE rather
       than as a filled header band: it marks the section at a glance for
       almost no ink, so a column of six sections stays calm instead of
       becoming six coloured stripes competing with the data. */
    <section className={`relative min-w-0 overflow-hidden rounded-lg border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-dark-border dark:bg-dark-bg2 ${className}`}>
      <span className={`absolute inset-y-0 left-0 w-[2px] opacity-60 ${t.rule}`} aria-hidden="true" />
      <div className={`flex items-center justify-between gap-3 border-b border-slate-100 px-3 dark:border-dark-border/60 ${compact ? "py-2" : "py-3"}`}>
        <Tag label={title} tone={tone} />
        {action}
      </div>
      <div className={compact ? "px-3 py-1" : "px-4 py-4"}>{children}</div>
    </section>
  );
}

/* ── A field, or nothing ──────────────────────────────────────────────────
   An Info tab full of "Not set" is a tab that tells you nothing while
   looking full. `Field` is a plain description of one field, and
   `FieldGrid` renders only the ones that HAVE a value — and renders nothing
   at all, section included, when none of them do. So the tab's length is
   the amount of real information about that message, which differs a lot
   between a synced Klaviyo campaign and a row typed into a store sheet. */
type Field = { label: string; value: React.ReactNode; tone?: TagTone; mono?: boolean };

const isBlank = (v: React.ReactNode) =>
  v == null || v === "" || v === "—" || v === "Not set";

/* ── The Info tab's layout ────────────────────────────────────────────────
   NOT a grid of bordered cards any more.

   The redesign skill names "three equal card columns" as the single most
   generic AI layout, and that is exactly what the Info tab had become:
   thirty little boxes, each with a border, a tint and a tag, so the chrome
   outweighed the content and every field shouted equally loudly.

   This is the editorial alternative the Minimalist register asks for — a
   definition list. Label left in small caps, value right in real ink,
   hairline rules between rows, no boxes at all. Two columns on a wide
   dialog, one on a narrow one. The result reads like a printed spec sheet:
   quiet, dense, and scannable down the label column, which is how anyone
   actually uses this tab — they are looking for ONE field.

   The colour budget drops with it. Tones now mark only the fields where
   category genuinely helps (money, health, time); everything else is
   neutral, which is the "restrained accent <= 10%" rule. */
function FieldGrid({ fields, cols = 2 }: { fields: Field[]; cols?: 1 | 2 | 3 | 4 }) {
  const shown = fields.filter(f => !isBlank(f.value));
  if (shown.length === 0) return null;
  return (
    <dl className={`grid grid-cols-1 gap-x-5 ${cols === 1 ? "" : cols === 4 ? "sm:grid-cols-2 xl:grid-cols-4" : cols === 3 ? "sm:grid-cols-2 xl:grid-cols-3" : "sm:grid-cols-2"}`}>
      {shown.map(f => (
        /* A two-track grid, not a `justify-between` flex row. Flex pushed
           each value to the row's right EDGE, so the values landed at a
           different x in every row — long label, short value, and nothing
           formed a column. Fixed tracks give the values a column of their
           own, and `justify-center` centres each one in it, so they line up
           down the list the same way the Activity tables do. */
        <div
          key={f.label}
          className="grid min-w-0 grid-cols-[minmax(80px,105px)_minmax(0,1fr)] items-baseline gap-3 border-b border-slate-100 py-2 last:border-b-0 dark:border-dark-border/50"
        >
          <dt className="flex min-w-0 items-center gap-1.5 text-[10px] font-medium text-slate-500 dark:text-dark-text3">
            {/* A 2px tick of the field's tone instead of a filled tag —
                enough to group money with money at a glance, quiet enough
                that a column of twelve labels stays a column of labels. */}
            {f.tone && f.tone !== "slate" && (
              <span className={`h-2.5 w-[2px] shrink-0 rounded-full ${TAG_TONE[f.tone]?.rule ?? ""}`} aria-hidden="true" />
            )}
            <span className="truncate">{f.label}</span>
          </dt>
          <dd
            className={`min-w-0 break-words text-left text-xs font-medium leading-5 tabular-nums text-slate-800 dark:text-dark-text ${f.mono ? "font-mono" : ""}`}
          >
            {f.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A section that disappears entirely when every field in it is empty.
 *
 *  MY BUG, and worth naming: this used to do
 *
 *      const grid = <FieldGrid fields={fields} />;
 *      if (!grid) return null;
 *
 *  `<FieldGrid />` is a JSX ELEMENT — an object — so it is always truthy no
 *  matter what the component returns once React renders it. The guard never
 *  fired, and "Additional sheet columns" rendered as an empty titled box on
 *  every Klaviyo row. Decide on the DATA, never on the element. */
function FieldSection({
  title,
  tone,
  fields,
  cols,
  action,
  className,
}: {
  className?: string;
  title: string;
  tone?: TagTone;
  fields: Field[];
  cols?: 1 | 2 | 3 | 4;
  action?: React.ReactNode;
}) {
  const shown = fields.filter(f => !isBlank(f.value));
  if (shown.length === 0) return null;
  return (
    <Section compact className={className} title={title} tone={tone} action={action}>
      <FieldGrid fields={shown} cols={cols} />
    </Section>
  );
}

function FieldCard({
  label,
  tone = "slate",
  value,
  mono = false,
}: {
  label: string;
  tone?: TagTone;
  value: React.ReactNode;
  mono?: boolean;
}) {
  /* No "Not set" branch: `FieldGrid` filters empty fields out before they
     get here, so a card on screen always carries a value.

     Flat — no gradient, no lift. The value is the thing to read, so it gets
     the ink and the size; the label is a small rectangular tag above it and
     stays quiet. `tabular-nums` keeps a grid of figures aligned column to
     column, which is the whole reason this is a grid and not prose. */
  return (
    <div className="rounded-md border border-slate-200/90 bg-slate-50/50 px-2.5 py-2 transition-colors duration-150 hover:bg-slate-50 dark:border-dark-border dark:bg-dark-bg3/25 dark:hover:bg-dark-bg3/40">
      <Tag label={label} tone={tone} size="xs" />
      <div className={`mt-1.5 break-words text-[13px] font-medium leading-snug tabular-nums text-slate-800 dark:text-dark-text ${mono ? "font-mono" : ""}`}>
        {value}
      </div>
    </div>
  );
}

