import { Bot, UserRound } from "lucide-react";
import { FIX_LABEL, whoseTurn, type FixStage, type RowFix } from "./recordTasks";

const TONE: Record<FixStage, string> = {
  open: "bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300",
  doing: "bg-indigo-500/10 text-indigo-700 ring-indigo-500/25 dark:text-indigo-300",
  stuck: "bg-red-500/10 text-red-700 ring-red-500/25 dark:text-red-300",
  sent_back: "bg-orange-500/10 text-orange-700 ring-orange-500/25 dark:text-orange-300",
  review: "bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300",
  fixed: "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300",
};

export function StagePill({ stage }: { stage: FixStage }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[13px] font-semibold ring-1 ring-inset ${TONE[stage]}`}>{FIX_LABEL[stage]}</span>;
}

/** Table cell: where the row's fix stands and who acts next. */
export function FixBadge({ fix }: { fix: RowFix | null }) {
  if (!fix) return <span className="text-dark-text3">–</span>;
  const turn = whoseTurn(fix.lead);
  return (
    <span className="inline-flex items-center gap-1.5">
      <StagePill stage={fix.stage} />
      {fix.openCount > 1 && <span className="text-[13px] text-dark-text3">+{fix.openCount - 1}</span>}
      {turn && <Turn name={turn} bot={Boolean(fix.lead.bot_id)} />}
    </span>
  );
}

export function Turn({ name, bot }: { name: string; bot?: boolean }) {
  return (
    <span className="inline-flex max-w-[140px] items-center gap-1 truncate text-[15px] text-dark-text2" title={`Whose turn: ${name}`}>
      {bot ? <Bot size={12} className="shrink-0 text-teal-600" /> : <UserRound size={12} className="shrink-0 text-dark-text3" />}
      <span className="truncate">{name}</span>
    </span>
  );
}
