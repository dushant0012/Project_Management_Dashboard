import { ArrowRight, CheckCircle2, Sparkles, XCircle } from "lucide-react";
import type { Review } from "../types";

const TONE: Record<Review["tone"], string> = {
  good: "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300",
  warn: "bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300",
  bad: "bg-red-500/10 text-red-700 ring-red-500/25 dark:text-red-300",
  neutral: "bg-dark-bg3 text-dark-text3 ring-dark-border",
};

/** Table cell: the one-line verdict. */
export function VerdictPill({ review }: { review?: Review }) {
  if (!review?.verdict) return <span className="text-dark-text3">–</span>;
  return (
    <span className={`inline-flex max-w-[240px] items-center truncate whitespace-nowrap rounded-md px-2 py-0.5 text-[13px] font-semibold ring-1 ring-inset ${TONE[review.tone]}`} title={review.next || review.verdict}>
      {review.verdict}
    </span>
  );
}

/** Pop-up card: our opinion — verdict, what works, what's wrong, what to do next. */
export function ReviewCard({ review }: { review: Review }) {
  return (
    <section className="overflow-hidden rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50/70 via-white to-violet-50/50 shadow-sm dark:border-indigo-500/30 dark:from-indigo-500/10 dark:via-dark-bg2 dark:to-violet-500/5">
      <h3 className="flex flex-wrap items-center gap-2 border-b border-indigo-100 px-4 py-2.5 text-[13px] font-bold text-slate-900 dark:border-indigo-500/20 dark:text-dark-text">
        <Sparkles size={14} className="text-indigo-500" />
        Our review
        <VerdictPill review={review} />
      </h3>
      <div className="grid gap-4 p-4 md:grid-cols-3">
        <List title="What works" items={review.good} empty="Nothing stands out yet." icon={<CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-500" />} />
        <List title="What's wrong" items={review.wrong} empty="Nothing wrong found." icon={<XCircle size={13} className="mt-0.5 shrink-0 text-red-500" />} />
        <div>
          <div className="mb-1.5 text-[13px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">What to do next</div>
          <p className="flex gap-1.5 text-[15px] text-dark-text">
            <ArrowRight size={13} className="mt-0.5 shrink-0 text-indigo-500" />
            {review.next || "Nothing for now."}
          </p>
        </div>
      </div>
    </section>
  );
}

function List({ title, items, empty, icon }: { title: string; items: string[]; empty: string; icon: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[13px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">{title}</div>
      {items.length === 0 ? (
        <p className="text-[15px] text-dark-text3">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((t) => (
            <li key={t} className="flex gap-1.5 text-[15px] text-dark-text">
              {icon}
              {t}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
