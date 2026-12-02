import { Clock } from "lucide-react";
import { StickyNote, Users } from "lucide-react";
import type { WListFieldCtx } from "../types";
import { DatedNoteEditor } from "../DatedNoteEditor";

/* The two note cards from the popup's Notes tab, lifted verbatim so the tab
   looks exactly as it did. Each is independently pushable: a manager who only
   ever reads their own note can put that one card on Overview without dragging
   the shared one along with it. */

export function ManagerNotesBody({ ctx }: { ctx: WListFieldCtx }) {
  return (
    <div className="group flex h-full min-h-0 flex-col rounded-2xl border border-indigo-500/25 bg-gradient-to-br from-indigo-500/[0.07] via-indigo-500/[0.02] to-transparent p-4 shadow-lg shadow-indigo-500/[0.04] transition-colors hover:border-indigo-500/40">
      <div data-profile-card-header className="mb-3 flex shrink-0 items-center justify-between gap-2 border-b border-indigo-500/15 pb-3">
        {ctx.cardControls?.drag}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-indigo-500/25 bg-indigo-500/15 shadow-sm shadow-indigo-500/20">
            <StickyNote size={13} className="text-indigo-300" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[11px] font-bold uppercase tracking-wider text-indigo-300 leading-none">Manager Notes</div>
            <div className="mt-0.5 text-[9px] text-indigo-400/60">Private</div>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-[9px] text-dark-text3">
          {ctx.savingPrivateNote
            ? <span className="inline-flex items-center gap-1 text-indigo-300"><Clock size={11} aria-hidden="true" /> Saving</span>
            : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-indigo-400/50" /> Only you</span>}
        </div>
        {ctx.cardControls?.actions}
      </div>
      <DatedNoteEditor
        tone="indigo"
        value={ctx.privateNote}
        disabled={!ctx.canEditNotes}
        onChange={next => {
          if (!ctx.canEditNotes) return;
          ctx.setPrivateNote(next);
          ctx.onPrivateNoteChange(ctx.customerKey, next);
        }}
        placeholder="Private note for today - only you can see this..."
      />
    </div>
  );
}

export function AgentNotesBody({ ctx }: { ctx: WListFieldCtx }) {
  const canEdit = ctx.canEditNotes;
  return (
    <div className="group flex h-full min-h-0 flex-col rounded-2xl border border-cyan-500/25 bg-gradient-to-br from-cyan-500/[0.07] via-cyan-500/[0.02] to-transparent p-4 shadow-lg shadow-cyan-500/[0.04] transition-colors hover:border-cyan-500/40">
      <div data-profile-card-header className="mb-3 flex shrink-0 items-center justify-between gap-2 border-b border-cyan-500/15 pb-3">
        {ctx.cardControls?.drag}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-cyan-500/25 bg-cyan-500/15 shadow-sm shadow-cyan-500/20">
            <Users size={13} className="text-cyan-300" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[11px] font-bold uppercase tracking-wider text-cyan-300 leading-none">Agent Notes</div>
            <div className="mt-0.5 text-[9px] text-cyan-400/60">Shared</div>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-[9px] text-dark-text3">
          {ctx.savingAgentNote
            ? <span className="inline-flex items-center gap-1 text-cyan-300"><Clock size={11} aria-hidden="true" /> Saving</span>
            : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-cyan-400/50" /> Team-wide</span>}
        </div>
        {ctx.cardControls?.actions}
      </div>
      <DatedNoteEditor
        tone="cyan"
        value={ctx.agentNote}
        disabled={!canEdit}
        onChange={next => {
          if (!canEdit) return;
          ctx.setAgentNote(next);
          ctx.onAgentNoteChange(ctx.customer?.customer_name, next);
        }}
        placeholder={canEdit ? "Shared note for today - everyone on the team can see this..." : "Read-only"}
      />
    </div>
  );
}
