/**
 * Standard pop-up tabs any v2 page can switch on. Each one only needs the
 * shared PopupContext, so adding a tab here makes it available to every page.
 */
import { useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useGetSeriesQuery } from "../api/v2Api";
import type { FieldDef, TreeRow } from "../types";
import { formatDate, formatValue, isNumeric } from "../ui/format";
import { Pill } from "../ui/StatusBadge";
import type { PopupContext, PopupTab } from "./Popup";

/* ── Details: every field of the row ───────────────────────── */

export function FieldGrid({ row, fields, skip = [] }: { row: TreeRow; fields: FieldDef[]; skip?: string[] }) {
  const shown = fields.filter((f) => !skip.includes(f.key) && f.type !== "image" && f.key !== "name");
  return (
    <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
      {shown.map((f) => (
        <div key={f.key} className="flex items-baseline justify-between gap-3 border-b border-dark-border/70 py-2" title={f.description || undefined}>
          <dt className="text-[15px] text-dark-text3">{f.label}</dt>
          <dd className={`min-w-0 truncate text-right text-[15px] text-dark-text ${isNumeric(f.type) ? "tabular-nums" : ""}`}>
            {f.type === "status" ? <Pill>{String(row.fields[f.key] ?? "")}</Pill> : formatValue(f.type, row.fields[f.key])}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export const detailsTab: PopupTab = {
  key: "details",
  label: "Details",
  render: ({ row, fields }) => {
    const image = fields.find((f) => f.type === "image" && row.fields[f.key]);
    return (
      <div className="flex gap-5">
        <div className="min-w-0 flex-1">
          <FieldGrid row={row} fields={fields} />
        </div>
        {image && (
          <a href={String(row.fields[image.key])} target="_blank" rel="noreferrer" className="shrink-0">
            <img src={String(row.fields[image.key])} alt={image.label} className="w-40 rounded-lg ring-1 ring-dark-border" />
          </a>
        )}
      </div>
    );
  },
};

/* ── Trend: daily series from the page's source ────────────── */

function TrendChart({ page, row, range }: PopupContext) {
  const { data, isFetching, isError } = useGetSeriesQuery({ page, row: row.id, start: range.start, end: range.end });
  const [metric, setMetric] = useState<string | null>(null);
  if (isError) return <p className="text-[15px] text-dark-text3">Couldn't load the trend.</p>;
  if (!data) return <p className="text-[15px] text-dark-text3">{isFetching ? "Loading…" : "No data."}</p>;
  const m = data.metrics.find((x) => x.key === metric) ?? data.metrics[0];
  if (!m || data.points.length === 0) return <p className="text-[15px] text-dark-text3">No activity in this date range.</p>;
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {data.metrics.map((x) => (
          <button
            key={x.key}
            type="button"
            onClick={() => setMetric(x.key)}
            className={`h-7 rounded-md px-2.5 text-[15px] font-medium ${x.key === m.key ? "bg-dark-accent text-white" : "bg-dark-bg3 text-dark-text2 hover:text-dark-text"}`}
          >
            {x.label}
          </button>
        ))}
      </div>
      <div className="h-64 rounded-xl border border-dark-border bg-dark-bg2 p-3">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data.points} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="rgb(var(--chart-grid))" strokeDasharray="3 4" vertical={false} />
            <XAxis dataKey="date" tickFormatter={(d) => formatDate(String(d))} tick={{ fontSize: 11, fill: "rgb(var(--text3))" }} axisLine={false} tickLine={false} minTickGap={16} />
            <YAxis tick={{ fontSize: 11, fill: "rgb(var(--text3))" }} axisLine={false} tickLine={false} width={52} tickFormatter={(v) => formatValue(m.type, Number(v), { compact: true })} />
            <Tooltip
              formatter={(v) => [formatValue(m.type, Number(v)), m.label]}
              labelFormatter={(d) => formatDate(String(d), true)}
              contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border))", borderRadius: 8, fontSize: 12 }}
            />
            <Line type="monotone" dataKey={m.key} stroke="rgb(var(--accent))" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export const trendTab: PopupTab = { key: "trend", label: "Trend", render: (ctx) => <TrendChart {...ctx} /> };

/* ── Children: the rows nested under this one ──────────────── */

export function childrenTab(label: string, columns: string[]): PopupTab {
  return {
    key: "children",
    label,
    when: (row) => row.children.length > 0,
    badge: ({ row }) => row.children.length,
    render: ({ row, fields, openRow, extras }) => {
      const cols = columns.map((k) => fields.find((f) => f.key === k)).filter((f): f is FieldDef => Boolean(f));
      const status = extras.rowStatus as ((r: TreeRow) => ReactNode) | undefined;
      return (
        <div className="overflow-hidden rounded-xl border border-dark-border">
          <table className="w-full text-[15px]">
            <thead className="bg-dark-bg2">
              <tr>
                <th className="px-3 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3">Name</th>
                {status && <th className="px-3 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3">Status</th>}
                {cols.map((f) => (
                  <th key={f.key} className="px-3 py-2 text-right text-[13px] font-semibold uppercase tracking-wide text-dark-text3">{f.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {row.children.map((c) => (
                <tr key={c.id} onClick={() => openRow(c)} className="cursor-pointer border-t border-dark-border/70 hover:bg-dark-bg3/70">
                  <td className="px-3 py-2 font-medium text-dark-text">{c.title}</td>
                  {status && <td className="px-3 py-2">{status(c)}</td>}
                  {cols.map((f) => (
                    <td key={f.key} className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-dark-text2">{formatValue(f.type, c.fields[f.key])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    },
  };
}
