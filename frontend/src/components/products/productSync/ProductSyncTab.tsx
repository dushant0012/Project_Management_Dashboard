import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { api } from "../../../lib/api";
import ColorableTable from "../../table/ColorableTable";
import HealthHub, { type HubModel } from "../../ops_health/HealthHub";
import { useHubExtras } from "../../ops_health/hubExtras";
import HealthSkeleton from "../../ops_health/HealthSkeleton";
import type { HealthDetail, HealthField, HealthTone } from "../../../types/opsHealth";
import {
  buildModel, shortChannel, toSyncData,
  type Check, type Issue, type ProductSyncPayload, type SyncModel,
} from "./productSyncModel";

/**
 * Products → Product Sync: health of Grokbot's weekly sweep of the Master Product board.
 * Reads the "Grok Dashboard Sync" sheet (read-only); the rules live in productSyncModel.ts and the
 * page is the shared Audit-layout health page (HealthHub) that the other four health pages use.
 */

const REFRESH_MS = 15 * 60e3;
// Board columns in buildModel's order: Needs you, Make it permanent, Fix the system, Cleared recently.
const COLUMN_KEYS = ["needs_you", "permanent", "system", "cleared"];
const COLUMN_TONES: HealthTone[] = ["bad", "warn", "info", "good"];
const HEADLINE = { RED: "Something needs fixing", YELLOW: "Keep an eye on it", OK: "You're good" } as const;
const fmtDate = (d: Date | null) => (d ? d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "—");
const show = (v: unknown) => (v === "" || v == null ? "—" : String(v));

export default function ProductSyncTab({ onOpenProduct }: { onOpenBoard?: () => void; onOpenProduct?: (style: string) => void }) {
  const [payload, setPayload] = useState<ProductSyncPayload | null>(null);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async (refresh: boolean) => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const data = await api.getProductSync(refresh);
      if (id !== requestId.current) return;
      setPayload(data);
      setLoadedAt(new Date());
      setError(data.stale ? data.error || "Google Sheets did not answer" : null);
    } catch (err) {
      if (id !== requestId.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => void load(false), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const data = useMemo(() => (payload && loadedAt ? toSyncData(payload, loadedAt) : null), [payload, loadedAt]);
  const model = useMemo(() => (data ? buildModel(data) : null), [data]);
  // Subtasks, the team's names for items and items added from a column's +: the same as every health page.
  const { subtasks, apply } = useHubExtras("product-sync");
  const hub = useMemo(() => apply(model ? toHubModel(model, payload?.sheet_url, onOpenProduct) : null), [model, payload?.sheet_url, onOpenProduct, apply]);

  if (!hub || !model) {
    return loading
      ? <HealthSkeleton name="Product Sync" />
      : <div role="alert" className="rounded-md border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-[13px] text-red-700 dark:text-red-300">Can&apos;t load the Product Sync sheet: {error}</div>;
  }
  return (
    <HealthHub kind="product-sync" title="Product Sync" model={hub} sheet={{ name: "Grok Dashboard Sync sheet", url: payload?.sheet_url }}
      fetchedAt={payload?.fetched_at || loadedAt} tagLabel="Channel" refreshing={loading} onRefresh={() => void load(true)}
      warning={error ? `Couldn't refresh (${error}). Showing the last data loaded.` : null} embedded checksExtra={<Sweeps trend={model.footer.trend} />}
      subtasks={subtasks} />
  );
}

function toHubModel(model: SyncModel, sheetUrl?: string, onOpenProduct?: (style: string) => void): HubModel {
  const reds = model.checks.filter(c => c.status === "RED").length, yellows = model.checks.filter(c => c.status === "YELLOW").length;
  return {
    overall: model.overall,
    headline: HEADLINE[model.overall],
    summary: {
      RED: `${reds} urgent, ${yellows} to keep an eye on. Click one to see what's behind it.`,
      YELLOW: `${yellows} thing${yellows === 1 ? "" : "s"} to watch, nothing urgent.`,
      OK: "Nothing is highlighted on the board, and every fix is permanent.",
    }[model.overall],
    nums: model.nums.map(([value, label]) => ({ value, label })),
    bots: model.botLine.map(([ok, text]) => ({ ok, text })),
    columns: model.columns.map((column, index) => ({
      key: COLUMN_KEYS[index] ?? `column_${index}`, title: column.title, hint: column.hint, ok: column.ok, tone: COLUMN_TONES[index] ?? "neutral",
    })),
    items: model.columns.flatMap((column, index) => column.cards.map(card => ({
      id: card.key, level: card.level, column: COLUMN_KEYS[index] ?? `column_${index}`, title: card.title, tag: card.tag ?? null,
      // The sheet's own Issue ID (or the check's), not the column: subtasks follow an issue from column to column.
      key: card.issue ? `issue:${card.issue.id.trim().toLowerCase()}` : card.check ? `check:${card.check.id}` : undefined,
      age: card.age, what: card.what ?? "", tags: card.tags.map(text => ({ text, tone: "neutral" as const })),
      detail: card.issue ? issueHealthDetail(card.issue, sheetUrl) : checkHealthDetail(card.check!, sheetUrl),
      // A style's issue opens that product, as the card always did.
      openProduct: card.issue && onOpenProduct ? () => onOpenProduct(card.issue!.style) : undefined,
    }))),
    checks: model.checks.map(check => ({
      id: check.id, name: check.name, status: check.status, value: check.count >= 999 ? "never" : `${check.count}${check.unit}`,
      limit: `${check.flagAt}${check.unit}`, area: check.system ? "System" : "Board", todo: check.todo, detail: checkHealthDetail(check, sheetUrl),
    })),
    sections: [
      { title: "Open by channel", chips: model.footer.channels.map(ch => ({ text: `${shortChannel(ch.name)} · ${ch.red} red · ${ch.yellow} yellow`, tone: ch.red ? "bad" : ch.yellow ? "warn" : "good" })) },
      { title: "Open by issue type", chips: model.footer.types.map(([type, n]) => ({ text: `${type} · ${n}`, tone: "neutral" })) },
    ],
    checksNote: model.footer.summary,
  };
}

/** Grokbot's last sweeps, under the health checks (it was the bottom of the old footer box). */
function Sweeps({ trend }: { trend: SyncModel["footer"]["trend"] }) {
  return (
    <section className="oh-extra tm-mgrp" style={{ "--g": "rgb(var(--text))" } as CSSProperties} aria-label="Recent sweeps">
      <div className="tm-mgh"><span className="tm-gname">Recent sweeps</span><span className="tm-n">{trend.length}</span></div>
      <div className="overflow-x-auto">
        <ColorableTable id="OpsHealth-product-sync-sweeps"><table className="tm-mtable">
          <thead><tr>{["Sweep", "Flags found", "Auto-fixed", "Escalated", "Health"].map(head => <th key={head}>{head}</th>)}</tr></thead>
          <tbody>
            {trend.length ? trend.map((row, i) => (
              <tr key={i}>
                {[fmtDate(row.date), row.flags, show(row.fixed), show(row.escalated), row.health != null ? `${(row.health * 100).toFixed(1)}%` : "—"].map((value, j) =>
                  <td key={j} className="tabular-nums">{value}</td>)}
              </tr>
            )) : <tr><td colSpan={5} className="tm-muted">Nothing logged.</td></tr>}
          </tbody>
        </table></ColorableTable>
      </div>
    </section>
  );
}

function issueHealthDetail(i: Issue, sheetUrl?: string): HealthDetail {
  const fields: Array<[string, unknown]> = [
    ["Style", i.style], ["Issue", i.type], ["Channel", i.channel], ["Board field", i.header || i.field],
    ["On the board", i.cell], ["Expected (Master)", i.expected], ["Before", i.before], ["After", i.after],
    ["Status", i.status], ["Fix type", i.fixType], ["Fix taken", i.action], ["Fixed in", i.fixedIn],
    ["Verified clear", i.verified], ["Severity", i.sev], ["First seen", fmtDate(i.first)], ["Last seen", fmtDate(i.last)],
    ["Open for", `${i.age} days`], ["Times seen", `${i.seen} time${i.seen === 1 ? "" : "s"}`],
    ["Owner", i.owner], ["Priority", i.prio], ["Bot confidence", i.conf], ["Issue ID", i.id], ["Notes", i.notes],
  ];
  return {
    title: `Style ${i.style} - ${i.type}`,
    subtitle: `${shortChannel(i.channel)} - ${show(i.status)}`,
    status: i.light === "GREEN" ? "OK" : i.light,
    fields: fields.map(([label, value]): HealthField => ({ label, value: show(value), note: null, url: null })),
    more: 0, table: null,
    note: "To update this issue, edit its row on the Action Queue tab of the Sync sheet or ask Grokbot to re-check it.",
    link: sheetUrl ? { label: "Open Sync sheet", url: sheetUrl } : null,
  };
}

function checkHealthDetail(check: Check, sheetUrl?: string): HealthDetail {
  return {
    title: check.name, subtitle: check.todo, status: check.status,
    fields: [
      { label: "Current value", value: check.count >= 999 ? "Nothing logged yet" : `${check.count}${check.unit}`, note: null, url: null },
      { label: "Threshold", value: `${check.flagAt}${check.unit}`, note: null, url: null },
      { label: "Related issues", value: String(check.issues.length), note: null, url: null },
    ],
    more: 0,
    note: "To snooze this check, add a Health check row with this exact name to the sheet's Ignore List tab.",
    table: check.issues.length ? {
      title: "Related issues", columns: ["Style", "Channel", "Issue", "Status", "Owner"],
      rows: check.issues.map(i => [i.style, shortChannel(i.channel), i.type, show(i.status), show(i.owner)]),
    } : null,
    link: sheetUrl ? { label: "Open Sync sheet", url: sheetUrl } : null,
  };
}
