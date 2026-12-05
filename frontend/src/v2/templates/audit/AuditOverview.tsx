/**
 * The pop-up's Overview tab for audit pages: the key numbers and how they
 * changed, our review, every finding in plain words with "Create task" or
 * "Dismiss", and the row's owner.
 */
import { CheckCircle2, EyeOff, RotateCcw, UserRound } from "lucide-react";
import { useState } from "react";
import { assigneeChoices } from "../../../components/task_management/model";
import { useUpdateRowMetaMutation } from "../../api/v2Api";
import { TASK_TAB, type PopupContext } from "../../popup/Popup";
import { FieldGrid } from "../../popup/tabs";
import { ProposalCard } from "../../tasks/ProposalCard";
import { CreateTaskForm, type TaskDraft } from "../../tasks/CreateTaskForm";
import { StagePill, Turn } from "../../tasks/FixBadge";
import { fixStage, taskStyleFor, whoseTurn, type usePageTasks } from "../../tasks/recordTasks";
import { Delta } from "../../ui/Delta";
import { formatDate, formatValue } from "../../ui/format";
import { ReviewCard } from "../../ui/Review";
import { HealthBadge } from "../../ui/StatusBadge";
import { PinnedCards, useOverviewLayout } from "../../ui/columnTools";
import { LayoutSwitch } from "../master/RecordViews";
import type { ColumnLook, PageLook } from "../../types";
import type { AuditConfig, AuditedRow, Finding } from "./types";

const SEVERITY_STYLE = {
  problem: "border-red-500/30 bg-red-500/5",
  attention: "border-amber-500/30 bg-amber-500/5",
};

interface Props {
  ctx: PopupContext;
  config: AuditConfig;
  audit: AuditedRow;
  idleLabel: string;
  tasks: ReturnType<typeof usePageTasks>;
  canEdit: boolean;
  /** Page-specific block shown above the review (e.g. each store's status and price). */
  top?: React.ReactNode;
  /** The second overview: numbers switched on from the Analytics tab. Starts empty. */
  pins?: { keys: string[]; look?: PageLook; onLook?: (key: string, patch: ColumnLook) => Promise<unknown>; onUnpin?: (key: string) => void };
}

export function draftFor(f: Finding, row: PopupContext["row"]): TaskDraft {
  const fix = f.check.fix;
  return {
    title: f.taskTitle || `Fix: ${f.check.label} · ${row.title}`,
    // A nested row's subtitle is its parent (e.g. the flow of an email); a top row's is a summary, so leave it out.
    problem: [`${row.parent_id && row.subtitle ? `${row.subtitle} › ` : ""}${row.title}`, f.message].filter(Boolean).join("\n"),
    steps: typeof fix === "function" ? fix(row) : fix ?? [],
    priority: f.check.severity === "problem" ? "High" : "Medium",
    human: f.check.human,
  };
}

export function AuditOverview({ ctx, config, audit, idleLabel, tasks, canEdit, top, pins }: Props) {
  const { row, fields, page } = ctx;
  const [drafting, setDrafting] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [updateMeta, { isLoading: savingMeta }] = useUpdateRowMetaMutation();
  const highlight = config.popup.highlight.map((k) => fields.find((f) => f.key === k)).filter((f) => f !== undefined);
  const rowTasks = tasks.fixFor(row.id)?.tasks ?? [];
  const style = taskStyleFor(page, row.id);
  const previous = ctx.extras.previous as { start: string; end: string } | undefined;
  const periodLabel = previous ? `${formatDate(previous.start)} – ${formatDate(previous.end)}` : undefined;
  const owner = row.meta?.owner ?? "";
  const [overviewLayout, setOverviewLayout] = useOverviewLayout(`v2:${page}:overview2:layout`);
  const pageBadge = ctx.extras.badge as ((h: "problem" | "attention") => React.ReactNode) | undefined;
  // Settings' active users, plus the current owner if they're not in that list (e.g. a designer added by name).
  const people = tasks.board ? assigneeChoices(tasks.board) : [];
  if (owner && !people.includes(owner)) people.unshift(owner);

  /** A task already made for this finding (its title starts with the finding's label). */
  const taskFor = (f: Finding) => rowTasks.find((t) => (f.taskTitle && t.image_label === f.taskTitle) || t.image_label.startsWith(`Fix: ${f.check.label}`));

  const setMeta = (change: Record<string, unknown>) => void updateMeta({ page, row: row.id, change }).unwrap().catch(() => undefined);

  return (
    <div className="space-y-5">
      {!pins && (
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 pl-3 pr-2 text-[13px] text-dark-text">
          <UserRound size={14} className="text-dark-text3" />
          <span className="text-dark-text3">Owner</span>
          <select
            value={owner}
            disabled={!canEdit || savingMeta}
            onChange={(e) => setMeta({ owner: e.target.value })}
            className="h-7 rounded-md border-0 bg-transparent pr-1 text-[13px] font-medium text-dark-text outline-none disabled:opacity-60"
            title="Who looks after this. New tasks go to them."
          >
            <option value="">Nobody yet</option>
            {people.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        {periodLabel && <span className="text-[12px] text-dark-text3">Changes are against the previous period ({periodLabel}).</span>}
      </div>
      )}

      {pins ? (
        pins.keys.length > 0 ? (
          <div className="space-y-2">
          <LayoutSwitch value={overviewLayout} onChange={setOverviewLayout} />
          <PinnedCards layout={overviewLayout} keys={pins.keys} fields={fields} valueOf={(f) => row.fields[f.key]} prevOf={(f) => row.prev?.[f.key]} look={pins.look} onLook={pins.onLook} onUnpin={pins.onUnpin} periodLabel={periodLabel} />
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-dark-border px-4 py-8 text-center text-[13px] text-dark-text3">
            Empty. Switch on <b>2nd</b> on any number in <button type="button" onClick={() => ctx.openTab("analytics")} className="font-semibold text-dark-accent hover:underline">Analytics</button>.
          </p>
        )
      ) : (
        highlight.some((f) => row.fields[f.key] !== null && row.fields[f.key] !== undefined) && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3">
          {highlight.filter((f) => row.fields[f.key] !== null && row.fields[f.key] !== undefined).slice(0, 4).map((f) => (
            <article key={f.key} className="min-w-0 rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 dark:border-dark-border dark:bg-dark-bg3" title={f.description || undefined}>
              <div className="truncate text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">{f.label}</div>
              <div className="mt-2 truncate text-xl font-bold tabular-nums text-slate-950 dark:text-dark-text">{formatValue(f.type, row.fields[f.key], { compact: true })}</div>
              <div className="mt-1 h-4">
                <Delta fieldKey={f.key} type={f.type} now={row.fields[f.key]} prev={row.prev?.[f.key]} periodLabel={periodLabel} />
              </div>
            </article>
          ))}
        </div>
        )
      )}

      {/* The Overview shows only what was switched on; the audit's findings stay reachable when there are any. */}
      {(!pins || audit.findings.length > 0) && (
      <details className="group rounded-xl border border-dark-border bg-dark-bg2/40 px-4 py-3">
        <summary className="cursor-pointer text-[13px] font-semibold text-dark-text">
          {pins ? `What the audit found · ${audit.findings.length}` : `More about this ${ctx.extras.noun ? String(ctx.extras.noun) : "record"}`}
        </summary>
        <div className="mt-4 space-y-5">
      {top}

      {row.review && <ReviewCard review={row.review} />}

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
        <h3 className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-900 dark:border-dark-border dark:text-dark-text">
          <span>What the audit found</span>
          {rowTasks.length > 0 && (
            <button type="button" onClick={() => ctx.openTab(TASK_TAB.subtasks)} className="text-[11px] font-semibold text-indigo-600 hover:underline dark:text-indigo-300">
              {rowTasks.length} task{rowTasks.length === 1 ? "" : "s"} on this →
            </button>
          )}
        </h3>
        <div className="space-y-2 p-4">
          {audit.health === "idle" && <p className="text-sm text-dark-text2">{idleLabel} in this date range, so there is nothing to judge.</p>}
          {audit.health !== "idle" && audit.findings.length === 0 && (
            <p className="flex items-center gap-2 text-sm text-dark-text">
              <CheckCircle2 size={16} className="text-emerald-500" /> All checks passed.
            </p>
          )}
          {audit.findings.map((f) => {
            const existing = taskFor(f);
            const isChildSummary = f.check.key.startsWith("children-");
            return (
              <div key={f.check.key} className={`rounded-xl border px-4 py-3 ${SEVERITY_STYLE[f.check.severity]}`}>
                <div className="flex flex-wrap items-center gap-2">
                  {pageBadge ? pageBadge(f.check.severity) : <HealthBadge health={f.check.severity} />}
                  <span className="text-sm font-semibold text-dark-text">{f.check.label}</span>
                  {f.source && <span className="rounded bg-teal-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-teal-700 dark:text-teal-300">{f.source}</span>}
                  <span className="ml-auto flex items-center gap-2">
                    {existing ? (
                      <>
                        <StagePill stage={fixStage(existing)} />
                        {whoseTurn(existing) && <Turn name={whoseTurn(existing)} bot={Boolean(existing.bot_id)} />}
                        <button type="button" onClick={() => ctx.openTab(TASK_TAB.checklist)} className="text-[12px] font-semibold text-indigo-600 hover:underline dark:text-indigo-300">
                          Open task
                        </button>
                      </>
                    ) : (
                      !isChildSummary &&
                      drafting !== f.check.key &&
                      dismissing !== f.check.key && (
                        <>
                          {canEdit && (
                            <button type="button" onClick={() => setDismissing(f.check.key)} className="tm-btn ghost" title="Not a problem here: hide it and keep the status clean">
                              <EyeOff size={13} /> Dismiss
                            </button>
                          )}
                        </>
                      )
                    )}
                  </span>
                </div>
                {f.message && <p className="mt-1 text-[13px] text-dark-text2">{f.message}</p>}
                {!existing && !isChildSummary && drafting !== f.check.key && dismissing !== f.check.key && tasks.canCreate && tasks.board && (
                  <ProposalCard
                    board={tasks.board}
                    connectionKey={tasks.connectionKey}
                    style={style}
                    draft={draftFor(f, row)}
                    botId={config.bot}
                    owner={owner || undefined}
                    onEdit={() => setDrafting(f.check.key)}
                    onCreated={() => undefined}
                  />
                )}
                {drafting === f.check.key && tasks.board && (
                  <div className="mt-3">
                    <CreateTaskForm
                      board={tasks.board}
                      connectionKey={tasks.connectionKey}
                      style={style}
                      draft={draftFor(f, row)}
                      defaultOwner={owner}
                      onCancel={() => setDrafting(null)}
                      onCreated={() => setDrafting(null)}
                    />
                  </div>
                )}
                {dismissing === f.check.key && (
                  <DismissForm
                    onCancel={() => setDismissing(null)}
                    onDismiss={(reason, days) => {
                      setMeta({ dismiss: { key: f.check.key, reason, days } });
                      setDismissing(null);
                    }}
                  />
                )}
              </div>
            );
          })}
          {audit.dismissed.length > 0 && (
            <details className="rounded-xl border border-dashed border-dark-border px-4 py-2">
              <summary className="cursor-pointer text-[12px] font-semibold text-dark-text3">
                {audit.dismissed.length} dismissed finding{audit.dismissed.length === 1 ? "" : "s"}
              </summary>
              <ul className="mt-2 space-y-2">
                {audit.dismissed.map((f) => {
                  const d = row.meta?.dismissed[f.check.key];
                  return (
                    <li key={f.check.key} className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className="font-medium text-dark-text2 line-through">{f.check.label}</span>
                      {d && (
                        <span className="text-[12px] text-dark-text3">
                          {d.reason ? `“${d.reason}” · ` : ""}
                          {d.by}, {formatDate(d.at)}
                          {d.until ? ` · until ${formatDate(d.until)}` : " · for good"}
                        </span>
                      )}
                      {canEdit && (
                        <button type="button" onClick={() => setMeta({ restore: f.check.key })} className="ml-auto inline-flex items-center gap-1 text-[12px] font-semibold text-indigo-600 hover:underline dark:text-indigo-300">
                          <RotateCcw size={12} /> Bring back
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
          {tasks.unavailable && <p className="text-[12px] text-dark-text3">Task Management couldn't be reached, so tasks can't be created right now.</p>}
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
        <h3 className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-900 dark:border-dark-border dark:text-dark-text">Details</h3>
        <div className="px-4 pb-2">
          <FieldGrid row={row} fields={fields} skip={config.popup.highlight} />
        </div>
      </section>
        </div>
      </details>
      )}
    </div>
  );
}

function DismissForm({ onCancel, onDismiss }: { onCancel: () => void; onDismiss: (reason: string, days: number | null) => void }) {
  const [reason, setReason] = useState("");
  const [days, setDays] = useState<string>("30");
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 p-2">
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why it's not a problem (optional)" className="input-field h-8 min-w-[220px] flex-1 text-[13px]" autoFocus />
      <select value={days} onChange={(e) => setDays(e.target.value)} className="input-field h-8 text-[13px]">
        <option value="7">For 7 days</option>
        <option value="30">For 30 days</option>
        <option value="90">For 90 days</option>
        <option value="">For good</option>
      </select>
      <button type="button" onClick={onCancel} className="btn-secondary h-8">
        Cancel
      </button>
      <button type="button" onClick={() => onDismiss(reason.trim(), days ? Number(days) : null)} className="btn-primary h-8">
        Dismiss
      </button>
    </div>
  );
}
