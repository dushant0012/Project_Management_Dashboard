import type { ReactNode } from "react";
import type { SopFieldCtx } from "../types";
import { ColumnPill, type HeaderTone } from "../../../ColumnPill";

/* A boarded card is the same section as its home tab, so it wears the same
   coloured pill. The tone is derived from the label rather than threaded
   through every call site — one map here beats nine prop changes, and a card
   added later simply falls back to indigo. */
const SECTION_TONE: Record<string, HeaderTone> = {
  Description: "indigo",
  Details: "violet",
  Subtasks: "sky",
  "Assign Assets": "cyan",
  "Employee Assets": "violet",
  SOP: "indigo",
  Workflow: "sky",
  Activity: "emerald",
  History: "amber",
  "Insights & Metrics": "rose",
};

/* ── Overview cards ARE tab sections ───────────────────────────────────────
 * The rule this file exists to satisfy: a component on the Overview board must
 * look and be sized exactly like the same section does in its home tab (Asset,
 * SOP, Activity …). So the markup here is not a new "card" design — it is the
 * SOP drawer's own section vocabulary, copied verbatim from the Asset tab:
 *
 *   outer   rounded-xl border border-dark-border bg-dark-bg p-5 shadow-xl
 *   label   mb-2 text-[10px] font-bold uppercase tracking-wide text-indigo-300
 *   body    rounded-lg border border-dark-border/40 bg-dark-bg2/60 px-4 py-3
 *
 * The earlier version invented its own chip-and-subtitle card chrome at a fixed
 * 420×300, which is why a pushed Description read as a small floating box
 * instead of the full-width section it is one tab over. Matching the vocabulary
 * is the whole fix; the board only decides WHERE a section sits, never how it
 * looks.
 */

/** The section shell. One per card, so a card and a section are the same object. */
function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-md border border-dark-border bg-dark-bg2 p-5 shadow-sm dark:border-dark-border dark:bg-dark-bg dark:shadow-xl">
      <div className="mb-2.5 shrink-0">
        <ColumnPill label={label} tone={SECTION_TONE[label] ?? "indigo"} size="md" />
      </div>
      {/* Scrolls inside the section rather than pushing the card open, because
          the board lets a card be resized by hand. */}
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}

/** The plain content box the Asset tab uses for prose. */
function Box({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-3 text-sm leading-relaxed text-slate-700 dark:border-dark-border/40 dark:bg-dark-bg2/60 dark:text-dark-text2">
      {children}
    </div>
  );
}

/** Shown when a slot is null — the section exists but this user cannot see it.
 *  Saying so beats an empty frame, which reads as a broken card. */
function NotAvailable({ what }: { what: string }) {
  return (
    <p className="px-1 py-6 text-center text-[12px] leading-relaxed text-slate-500 dark:text-dark-text3">
      {what} is not available to you on this task.
    </p>
  );
}

export function DescriptionBody({ ctx }: { ctx: SopFieldCtx }) {
  return (
    <Section label="Description">
      <Box>
        {ctx.row?.description || (
          <span className="text-slate-400 dark:text-dark-text3">No description in the sheet.</span>
        )}
      </Box>
    </Section>
  );
}

export function TaskFactsBody({ ctx }: { ctx: SopFieldCtx }) {
  const r = ctx.row || {};
  /* The Asset tab's Details row: three meta cells across. `auto-fit` rather
     than a hard `sm:grid-cols-3`, because this one can be resized narrow on the
     board and must reflow instead of overflowing. */
  /* EXACTLY the three cells the Asset tab's Details section shows, in its order.
     I had added Doer, Priority and Department here — they exist on the row, but
     they are not part of that section, and a component that shows more than the
     section it mirrors is not the same component. */
  const facts: [string, any, string][] = [
    ["Assignee", r.owner, "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300"],
    ["Spot Checker", r.spot_checker, "bg-sky-50 text-sky-700 dark:bg-sky-500/10 dark:text-sky-300"],
    ["Often", r.often, "bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300"],
  ];
  return (
    <Section label="Details">
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(170px,1fr))]">
        {facts.map(([label, value, chip]) => (
          <div
            key={label}
            className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5 dark:border-dark-border/40 dark:bg-dark-bg2/60"
          >
            <div className={`mb-1 inline-flex rounded px-1.5 py-[2px] text-[9px] font-bold uppercase tracking-wider ${chip}`}>
              {label}
            </div>
            <div className="break-words text-sm font-semibold text-slate-800 dark:text-dark-text">
              {value || <span className="font-normal text-slate-400 dark:text-dark-text3">—</span>}
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

/* A slot already carries its own heading and its own padding, so it is rendered
   BARE — a second label and a second border around it is duplicated chrome and
   dead vertical space. Only the bodies composed here (Description, Details) need
   the `Section` shell, because nothing else is drawing one for them. */
function Bare({ children, fallback, minH, minW }: { children: ReactNode; fallback: ReactNode; minH?: string; minW?: string }) {
  return (
    <div
      className={`h-full min-w-0 overflow-auto rounded-md border border-dark-border bg-dark-bg p-2.5 shadow-sm [&>*]:min-w-0 ${minH ?? ""}`}
    >
      {/* `minW` keeps a wide table at its real width so the card scrolls rather
          than letting the columns collapse into one another. */}
      <div className={minW ?? ""}>{children ?? fallback}</div>
    </div>
  );
}

/* Assign Assets and Employee Assets are a PAIR — the same section split in two.
   Left to content alone they would default to different heights purely because
   one happens to hold more links today, and the two would sit unevenly on the
   board. A shared floor makes them match on arrival; either can still be grown
   past it by hand or by its own content. */
const ASSET_PAIR_MIN_H = "min-h-[420px]";

export function SopStepsBody({ ctx }: { ctx: SopFieldCtx }) {
  return <Bare fallback={<NotAvailable what="The SOP section" />}>{ctx.sopSlot}</Bare>;
}

export function ActivityBody({ ctx }: { ctx: SopFieldCtx }) {
  return <Bare fallback={<NotAvailable what="The Activity section" />}>{ctx.checklistSlot}</Bare>;
}

export function HistoryBody({ ctx }: { ctx: SopFieldCtx }) {
  return <Bare fallback={<NotAvailable what="The History section" />}>{ctx.historySlot}</Bare>;
}

export function ResourcesBody({ ctx }: { ctx: SopFieldCtx }) {
  return <Bare fallback={<NotAvailable what="The Resources section" />}>{ctx.resourcesSlot}</Bare>;
}

export function InsightBody({ ctx }: { ctx: SopFieldCtx }) {
  return <Bare fallback={<NotAvailable what="The Insight section" />}>{ctx.insightSlot}</Bare>;
}

export function AssignedAssetsBody({ ctx }: { ctx: SopFieldCtx }) {
  return <Bare fallback={<NotAvailable what="The Assign Assets section" />}>{ctx.assignedAssetsSlot}</Bare>;
}

export function EmployeeAssetsBody({ ctx }: { ctx: SopFieldCtx }) {
  return <Bare fallback={<NotAvailable what="The Employee Assets section" />}>{ctx.employeeAssetsSlot}</Bare>;
}


export function WorkflowBody({ ctx }: { ctx: SopFieldCtx }) {
  return (
    <Bare
      minW="min-w-[720px]"
      fallback={
        <p className="px-1 py-6 text-center text-[12px] leading-relaxed text-dark-text3">
          This task has no subtasks, so it has no workflow.
        </p>
      }
    >
      {ctx.workflowSlot}
    </Bare>
  );
}

export function SubtasksBody({ ctx }: { ctx: SopFieldCtx }) {
  return (
    <Bare
      fallback={
        <p className="px-1 py-6 text-center text-[12px] leading-relaxed text-dark-text3">
          Subtasks belong to a parent task, so there are none to show here.
        </p>
      }
    >
      {ctx.subtasksSlot}
    </Bare>
  );
}

/* The Resources tab's own pair: the full, editable cards. They keep the shared
   height floor because they are the tall ones — the two must arrive matched
   rather than one running taller than the other purely by content. */
export function ResourcesAssignedBody({ ctx }: { ctx: SopFieldCtx }) {
  return (
    <Bare minH={ASSET_PAIR_MIN_H} fallback={<NotAvailable what="The Assign Assets section" />}>
      {ctx.resourcesAssignedSlot}
    </Bare>
  );
}

export function ResourcesEmployeeBody({ ctx }: { ctx: SopFieldCtx }) {
  return (
    <Bare minH={ASSET_PAIR_MIN_H} fallback={<NotAvailable what="The Employee Assets section" />}>
      {ctx.resourcesEmployeeSlot}
    </Bare>
  );
}
