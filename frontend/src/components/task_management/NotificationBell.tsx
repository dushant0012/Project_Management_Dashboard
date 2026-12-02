import { useCallback, useMemo, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { COMPLETION_PENDING_STATUS } from "../designer/pipelineShared";
import { useEscapeLayer } from "./escape";
import { peopleOf, shortDate, type BoardTask, type Me } from "./model";
import { taskStatusLevel } from "./ui";

export type BellItem = { id: number; label: string; note: string };
export type BellSection = { title: string; items: BellItem[] };

const itemKey = (section: BellSection, item: BellItem) => `${section.title}|${item.id}|${item.note}`;
const readSeen = (key: string) => {
  try { const value = JSON.parse(localStorage.getItem(key) || "[]"); return new Set<string>(Array.isArray(value) ? value : []); } catch { return new Set<string>(); }
};

/** Template E's bell, shared by Task Management and Audit: what needs you now, grouped. */
export function BellMenu({ sections, onOpen, seenKey }: { sections: BellSection[]; onOpen: (id: number) => void; seenKey: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEscapeLayer(close, open);
  const count = sections.reduce((n, s) => n + s.items.length, 0);
  // The list is what still needs you; the badge is only what you have not seen yet.
  // Saving just today's items means something that comes back later counts as new.
  // ponytail: remembered per browser; move to the server if people want it across devices.
  const [seen, setSeen] = useState<Set<string>>(() => readSeen(seenKey));
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const keys = sections.flatMap((s) => s.items.map((item) => itemKey(s, item)));
  const unseen = keys.filter((key) => !seen.has(key)).length;
  const toggle = () => {
    if (!open) {
      setFresh(new Set(keys.filter((key) => !seen.has(key))));
      const next = new Set(keys);
      setSeen(next);
      try { localStorage.setItem(seenKey, JSON.stringify([...next])); } catch { /* not remembered */ }
    }
    setOpen((v) => !v);
  };
  return (
    <>
      <button ref={anchor} type="button" className="tm-ibtn tm-bell" aria-label={unseen ? `${unseen} new notifications` : "Notifications"} aria-haspopup="dialog" aria-expanded={open}
        onClick={toggle}>
        <span className="tm-bell-icon">
          <Bell size={18} aria-hidden />
          {unseen > 0 && <span className="tm-belln">{unseen > 99 ? "99+" : unseen}</span>}
        </span>
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={320} onClose={close} className="tm-e tm-menu tm-bellmenu">
          {fresh.size > 0 && (
            <div className="tm-bellbar"><button type="button" className="tm-link" onClick={() => setFresh(new Set())}>Mark all as read</button></div>
          )}
          <div className="tm-menu-list" style={{ maxHeight: 360 }}>
            {sections.filter((s) => s.items.length).map((s) => (
              <div key={s.title}>
                <p className="tm-bellh">{s.title} · {s.items.length}</p>
                {s.items.slice(0, 20).map((item) => (
                  <button key={`${s.title}-${item.id}`} type="button" onClick={() => { close(); onOpen(item.id); }}>
                    <span className="flex min-w-0 flex-1 flex-col"><span className="truncate">{item.label}</span><small className="tm-muted">{item.note}</small></span>
                    {fresh.has(itemKey(s, item)) && <span className="tm-bellnew" role="img" aria-label="New" />}
                  </button>
                ))}
              </div>
            ))}
            {!count && <p className="tm-muted px-3 py-4 text-center text-xs">You're all caught up.</p>}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

/** Task Management: approvals waiting (reviewers) and your overdue tasks. */
export function NotificationBell({ tasks, me, onOpen }: { tasks: BoardTask[]; me: Me; onOpen: (taskId: number) => void }) {
  const sections = useMemo<BellSection[]>(() => {
    const today = new Date().toISOString().slice(0, 10);
    const mine = (t: BoardTask) => peopleOf(t.assigned_user).some((n) => n.toLowerCase() === me.name.toLowerCase());
    const approvals = me.can_review ? tasks.filter((t) => taskStatusLevel(t) === COMPLETION_PENDING_STATUS) : [];
    const overdue = tasks.filter((t) => mine(t) && t.due_date && t.due_date < today && taskStatusLevel(t) !== "Done")
      .sort((a, b) => (a.due_date ?? "").localeCompare(b.due_date ?? ""));
    return [
      { title: "Waiting for your approval", items: approvals.map((t) => ({ id: t.id, label: t.image_label, note: "Marked done, needs approval" })) },
      { title: "Your overdue tasks", items: overdue.map((t) => ({ id: t.id, label: t.image_label, note: `Was due ${shortDate(t.due_date!)}` })) },
    ];
  }, [tasks, me]);
  return <BellMenu sections={sections} onOpen={onOpen} seenKey={`tdo.task_management.bellSeen.v1.${me.id}`} />;
}
