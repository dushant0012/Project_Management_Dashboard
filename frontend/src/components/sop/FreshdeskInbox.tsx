import { FilterDropdown } from "../custom-pages/Filters";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Mail,
  MessageCircle,
  RefreshCw,
  Send,
  Tag,
  UserRound,
  X,
} from "lucide-react";
import { api } from "../../lib/api";

type Ticket = Awaited<ReturnType<typeof api.csTickets>>["tickets"][number];
type Conversation = Awaited<ReturnType<typeof api.csTicketConversations>>["conversations"][number];

const STATUS_OPTIONS = [
  { value: 2, label: "Open", tone: "text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/25" },
  { value: 3, label: "Pending", tone: "text-violet-700 dark:text-violet-300 bg-violet-500/10 border-violet-500/25" },
  { value: 6, label: "Waiting", tone: "text-cyan-700 dark:text-cyan-300 bg-cyan-500/10 border-cyan-500/25" },
  { value: 4, label: "Resolved", tone: "text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/25" },
  { value: 5, label: "Closed", tone: "text-dark-text3 bg-dark-bg3 border-dark-border" },
];

const PRIORITY_OPTIONS = [
  { value: 1, label: "Low" },
  { value: 2, label: "Medium" },
  { value: 3, label: "High" },
  { value: 4, label: "Urgent" },
];

function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function plainText(value: string | null | undefined) {
  return (value || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

function statusTone(status: number) {
  return STATUS_OPTIONS.find(item => item.value === status)?.tone || "text-dark-text2 bg-dark-bg3 border-dark-border";
}

function statusLabel(status: number) {
  return STATUS_OPTIONS.find(item => item.value === status)?.label || `Status ${status}`;
}

function TicketRow({ ticket, active, onOpen }: { ticket: Ticket; active: boolean; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen}
      className={`w-full border-b border-dark-border px-4 py-3 text-left transition-colors hover:bg-dark-bg3/70 ${active ? "bg-indigo-500/10 border-l-2 border-l-indigo-500" : "border-l-2 border-l-transparent"}`}>
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 truncate text-xs font-semibold text-dark-text">{ticket.requester_email || "Unknown customer"}</span>
        <span className="shrink-0 text-[10px] text-dark-text3">{formatDate(ticket.created_at)}</span>
      </div>
      <div className="mt-1 truncate text-[11px] font-medium text-dark-text2">{ticket.subject || "(no subject)"}</div>
      <div className="mt-2 flex items-center gap-1.5">
        <span className={`rounded-md border px-1.5 py-0.5 text-[9px] font-bold ${statusTone(ticket.status)}`}>{statusLabel(ticket.status)}</span>
        {ticket.priority_label && <span className="rounded-md border border-dark-border px-1.5 py-0.5 text-[9px] text-dark-text3">{ticket.priority_label}</span>}
        {ticket.group_name && <span className="min-w-0 truncate text-[9px] text-dark-text3">{ticket.group_name}</span>}
      </div>
    </button>
  );
}

function ConversationMessage({ message }: { message: Conversation }) {
  const agent = message.is_agent;
  return (
    <div className={`flex ${agent ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[86%] rounded-xl border px-3 py-2.5 ${agent ? "border-indigo-500/25 bg-indigo-500/10" : "border-dark-border bg-dark-bg3"}`}>
        <div className="mb-1 flex items-center gap-2 text-[10px]">
          <span className="font-semibold text-dark-text2">{message.author_name}</span>
          <span className="text-dark-text3">{formatDate(message.created_at)}</span>
        </div>
        <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-dark-text2">{plainText(message.body_text)}</p>
      </div>
    </div>
  );
}

export default function FreshdeskInbox({ canEdit = false }: { canEdit?: boolean }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Ticket | null>(null);
  const [messages, setMessages] = useState<Conversation[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [refreshingMessages, setRefreshingMessages] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const rows = 30;

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.csTickets({
        source: 1,
        status: statusFilter ? Number(statusFilter) : undefined,
        limit: rows,
        offset: page * rows,
        sort: "opened_desc",
      });
      setTickets(result.tickets);
      setTotal(result.total);
      setSelected(current => current && result.tickets.some(ticket => ticket.id === current.id)
        ? result.tickets.find(ticket => ticket.id === current.id) || current
        : result.tickets[0] || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "FreshDesk inbox could not be loaded.");
      setTickets([]);
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter]);

  const loadMessages = useCallback(async (ticket: Ticket, forceRefresh = false) => {
    if (forceRefresh) setRefreshingMessages(true);
    else setMessagesLoading(true);
    try {
      const result = await api.csTicketConversations(ticket.id, forceRefresh);
      setMessages(result.conversations);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not load the conversation.");
      setMessages([]);
    } finally {
      setMessagesLoading(false);
      setRefreshingMessages(false);
    }
  }, []);

  useEffect(() => { void loadTickets(); }, [loadTickets]);
  useEffect(() => {
    if (selected) void loadMessages(selected);
    else setMessages([]);
  }, [selected, loadMessages]);

  const visibleTickets = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return tickets;
    return tickets.filter(ticket => [ticket.subject, ticket.requester_email, ticket.group_name, ticket.agent_name]
      .some(value => String(value || "").toLowerCase().includes(query)));
  }, [tickets, search]);

  async function updateTicket(patch: { status?: number; priority?: number }) {
    if (!selected || !canEdit) return;
    setActionBusy(true);
    setNotice("");
    try {
      const updated = await api.csUpdateTicket(selected.id, patch);
      setSelected(updated.ticket);
      setTickets(items => items.map(item => item.id === updated.ticket.id ? updated.ticket : item));
      setNotice("Ticket updated.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Ticket update failed.");
    } finally {
      setActionBusy(false);
    }
  }

  async function sendReply() {
    if (!selected || !canEdit || !reply.trim()) return;
    setSending(true);
    setNotice("");
    try {
      await api.csReplyToTicket(selected.id, reply.trim());
      setReply("");
      await loadMessages(selected, true);
      setNotice("Reply sent through FreshDesk.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Reply could not be sent.");
    } finally {
      setSending(false);
    }
  }

  const pageCount = Math.max(1, Math.ceil(total / rows));

  return (
    <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-lg shadow-black/10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"><Mail size={15} /></span>
          <div>
            <h2 className="text-sm font-bold text-dark-text">Inbox</h2>
            <p className="text-[10px] text-dark-text3">Customer email, replies, and ticket workflow in one place</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search inbox…" className="h-8 w-44 rounded-lg border border-dark-border bg-dark-bg3 px-2.5 text-xs text-dark-text outline-none focus:border-indigo-500/50" />
          <FilterDropdown value={statusFilter} onChange={event => { setPage(0); setStatusFilter(event.target.value); }} className="h-8 rounded-lg border border-dark-border bg-dark-bg3 px-2 text-xs text-dark-text">
            <option value="">All statuses</option>
            {STATUS_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </FilterDropdown>
          <button type="button" onClick={() => void loadTickets()} disabled={loading} className="btn-secondary h-8 px-2.5 text-xs" title="Refresh inbox"><RefreshCw size={12} className={loading ? "animate-spin" : ""} /></button>
        </div>
      </div>

      {error && <div role="alert" className="border-b border-red-500/20 bg-red-500/5 px-4 py-2 text-xs text-red-700 dark:text-red-300">{error}</div>}
      {notice && <div className="flex items-center justify-between border-b border-indigo-500/20 bg-indigo-500/5 px-4 py-2 text-xs text-dark-text2"><span>{notice}</span><button type="button" onClick={() => setNotice("")}><X size={13} /></button></div>}

      <div className="grid min-h-[620px] grid-cols-1 lg:grid-cols-[minmax(260px,360px)_1fr]">
        <aside className="border-b border-dark-border lg:border-b-0 lg:border-r">
          <div className="flex items-center justify-between border-b border-dark-border px-4 py-2.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">{total} emails</span>
            <span className="text-[10px] text-dark-text3">Newest first</span>
          </div>
          <div className="max-h-[570px] overflow-y-auto">
            {loading ? <div className="p-5 text-center text-xs text-dark-text3">Loading inbox…</div>
              : visibleTickets.length === 0 ? <div className="p-5 text-center text-xs text-dark-text3">No customer emails match these filters.</div>
              : visibleTickets.map(ticket => <TicketRow key={ticket.id} ticket={ticket} active={selected?.id === ticket.id} onOpen={() => setSelected(ticket)} />)}
          </div>
          <div className="flex items-center justify-between border-t border-dark-border px-3 py-2">
            <button type="button" disabled={page === 0} onClick={() => setPage(value => value - 1)} className="tdo-pager-btn"><ChevronLeft size={12} /></button>
            <span className="text-[10px] text-dark-text3">Page {page + 1} / {pageCount}</span>
            <button type="button" disabled={page + 1 >= pageCount} onClick={() => setPage(value => value + 1)} className="tdo-pager-btn"><ChevronRight size={12} /></button>
          </div>
        </aside>

        <section className="flex min-w-0 flex-col">
          {!selected ? <div className="flex flex-1 items-center justify-center p-8 text-center text-xs text-dark-text3"><MessageCircle size={18} className="mr-2" /> Select an email to read it.</div> : (
            <>
              <header className="border-b border-dark-border px-5 py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="mb-1 flex items-center gap-2 text-[10px] text-dark-text3"><span>Ticket #{selected.id}</span><span>•</span><span>{formatDate(selected.created_at)}</span></div>
                    <h3 className="truncate text-base font-bold text-dark-text">{selected.subject || "(no subject)"}</h3>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-dark-text3"><UserRound size={12} /> {selected.requester_email || "Unknown customer"} {selected.group_name && <><Tag size={12} className="ml-2" /> {selected.group_name}</>}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <FilterDropdown aria-label="Ticket status" disabled={!canEdit || actionBusy} value={selected.status} onChange={event => void updateTicket({ status: Number(event.target.value) })} className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold ${statusTone(selected.status)}`}>
                      {STATUS_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </FilterDropdown>
                    <FilterDropdown aria-label="Ticket priority" disabled={!canEdit || actionBusy} value={selected.priority_label ? PRIORITY_OPTIONS.find(item => item.label === selected.priority_label)?.value || 2 : 2} onChange={event => void updateTicket({ priority: Number(event.target.value) })} className="rounded-lg border border-dark-border bg-dark-bg3 px-2 py-1.5 text-[11px] text-dark-text">
                      {PRIORITY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </FilterDropdown>
                    <button type="button" onClick={() => void loadMessages(selected, true)} disabled={refreshingMessages} className="btn-secondary px-2 py-1.5 text-[11px]" title="Refresh conversation"><RefreshCw size={12} className={refreshingMessages ? "animate-spin" : ""} /></button>
                  </div>
                </div>
              </header>
              <div className="flex-1 space-y-3 overflow-y-auto p-5">
                {messagesLoading ? <div className="text-center text-xs text-dark-text3">Loading conversation…</div>
                  : messages.length === 0 ? <div className="text-center text-xs text-dark-text3">No public messages found.</div>
                  : messages.map(message => <ConversationMessage key={String(message.id)} message={message} />)}
              </div>
              <footer className="border-t border-dark-border p-4">
                {!canEdit && <div className="mb-2 flex items-center gap-1.5 text-[10px] text-dark-text3"><Archive size={12} /> Read-only access — ask an administrator for Customer Service edit access to reply.</div>}
                <div className="flex items-end gap-2">
                  <textarea value={reply} onChange={event => setReply(event.target.value)} disabled={!canEdit || sending} rows={3} placeholder={canEdit ? "Write a reply to the customer…" : "Reply is disabled for read-only users"} className="min-h-[72px] flex-1 resize-y rounded-lg border border-dark-border bg-dark-bg3 p-2.5 text-xs text-dark-text outline-none focus:border-indigo-500/50 disabled:opacity-60" />
                  <button type="button" onClick={() => void sendReply()} disabled={!canEdit || sending || !reply.trim()} className="btn-primary min-h-[72px] px-3 text-xs disabled:opacity-50"><Send size={13} /> {sending ? "Sending…" : "Send reply"}</button>
                </div>
                <div className="mt-2 flex items-center gap-1 text-[10px] text-dark-text3"><Clock3 size={11} /> Replies are sent through FreshDesk and appear in the conversation after sync.</div>
              </footer>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
