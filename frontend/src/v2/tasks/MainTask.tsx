/**
 * Every task has one main place: the page it belongs to, in that page's Tasks.
 * Wherever else the task shows up (a record's findings, Connections, an
 * overview), that place links here — so the person, and the bot, always report
 * their work in the same pop-up.
 */
import { Check, Link2, Star } from "lucide-react";
import { useState } from "react";

export const mainTaskUrl = (page: string, taskId: number) => `/v2/${page}?view=tasks&task=${taskId}`;

export function MainTaskBanner({ page, pageTitle, taskId }: { page: string; pageTitle: string; taskId: number }) {
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}${mainTaskUrl(page, taskId)}`;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/5 px-3 py-2">
      <Star size={14} className="shrink-0 text-indigo-500" fill="currentColor" />
      <span className="text-[15px] font-bold text-dark-text">This is the main task</span>
      <span className="text-[15px] text-dark-text3">All the work is reported here · {pageTitle} → Tasks · #{taskId}</span>
      <button
        type="button"
        onClick={() => { void navigator.clipboard?.writeText(link).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }); }}
        className="ml-auto inline-flex h-7 items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 px-2 text-[13px] font-semibold text-dark-text2 hover:text-dark-text"
      >
        {copied ? <><Check size={11} /> Copied</> : <><Link2 size={11} /> Copy link</>}
      </button>
    </div>
  );
}

/** Shown anywhere a task appears away from its main place. */
export function MainTaskLink({ page, taskId, label }: { page: string; taskId: number; label?: string }) {
  return (
    <a href={mainTaskUrl(page, taskId)} className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/5 px-2 py-0.5 text-[13px] font-semibold text-indigo-700 hover:underline dark:text-indigo-300" title="Open the main task, where the work is reported">
      <Star size={10} fill="currentColor" /> Main task #{taskId}{label ? ` · ${label}` : ""} →
    </a>
  );
}

/** The MAIN TASK flag for the pop-up's one header line: flag, task number, copy link. */
export function MainTaskPill({ page, taskId }: { page: string; taskId: number }) {
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}${mainTaskUrl(page, taskId)}`;
  return (
    <span className="flex shrink-0 items-center gap-2 text-[13px]">
      <span className="rounded-full bg-indigo-500 px-2.5 py-0.5 font-bold uppercase tracking-wide text-white" title="The one place the work on this is reported">⭐ Main task</span>
      <span className="text-slate-500 dark:text-dark-text3">#{taskId}</span>
      <button
        type="button"
        onClick={() => { void navigator.clipboard?.writeText(link).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }); }}
        className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline dark:text-indigo-300"
        title="Copy a link to this main task"
      >
        {copied ? <><Check size={11} /> Copied</> : <><Link2 size={11} /> Copy link</>}
      </button>
    </span>
  );
}
