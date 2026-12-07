/**
 * Access & Safety — the owner's one place for people: invite an employee,
 * choose exactly which new dashboards each person sees (view or edit), lock
 * tabs inside a dashboard, turn an account off, read what people did, and
 * the regular safety checks. Admins only. The server enforces every rule.
 */
import { Check, ChevronDown, ChevronRight, Copy, Eye, Lock, Pencil, ShieldAlert, ShieldCheck, UserPlus } from "lucide-react";
import { useState } from "react";
import { useGetAccessQuery, useInviteMutation, useSaveAccessSettingsMutation, useSaveGrantsMutation, useSetActiveMutation, type AccessUser, type Grant, type SafetyCheck } from "../api/v2Api";
import { V2_MENU } from "../pages/menu";
import { PageHeader } from "../ui/PageHeader";

// Bookkeeping is owner-only (backend/v2/access.py OWNER_ONLY_PAGES), so it can't be granted here.
const PAGES = V2_MENU.filter((m) => !m.adminOnly && m.slug !== "bookkeeping");
const TONE = { bad: "border-red-500/40 bg-red-500/5", warn: "border-amber-500/40 bg-amber-500/5", good: "border-dark-border bg-dark-bg2" } as const;
const when = (s: string) => (s ? new Date(s.includes("T") ? s : `${s.replace(" ", "T")}Z`).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never");

export function AccessPage() {
  const { data, isLoading, isError } = useGetAccessQuery(undefined, { refetchOnFocus: true });
  const [saveSettings] = useSaveAccessSettingsMutation();
  const [setActive] = useSetActiveMutation();
  const [showLog, setShowLog] = useState(false);
  if (isLoading) return <div className="p-6 text-[15px] text-dark-text3">Loading…</div>;
  if (isError || !data) return <div className="p-6 text-[15px] text-dark-text3">Only admins can open this page.</div>;
  const todo = data.checks.filter((c) => c.tone !== "good").length;

  const act = (c: SafetyCheck, userId?: number) => {
    if (c.action === "close-signup") void saveSettings({ signup: "closed" });
    if (c.action === "deactivate" && userId) void setActive({ userId, active: false });
  };

  return (
    <div className="space-y-5 p-6">
      <PageHeader title="Access & Safety" description="Who can get in, which dashboards and tabs each person sees, and the regular safety checks." />

      <section>
        <h2 className="mb-2 flex items-center gap-2 text-[15px] font-bold text-dark-text">
          {todo ? <ShieldAlert size={16} className="text-amber-500" /> : <ShieldCheck size={16} className="text-emerald-500" />}
          Safety checks <span className="text-[15px] font-normal text-dark-text3">{todo ? `${todo} to look at` : "all clear"} · checked every time this page opens</span>
        </h2>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.checks.map((c) => (
            <div key={c.key} className={`rounded-2xl border p-4 ${TONE[c.tone]}`}>
              <div className="flex items-start gap-2">
                <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${c.tone === "bad" ? "bg-red-500" : c.tone === "warn" ? "bg-amber-500" : "bg-emerald-500"}`} />
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-semibold text-dark-text">{c.title}</div>
                  <p className="mt-0.5 text-[15px] text-dark-text2">{c.text}</p>
                  {c.fix && <p className="mt-1 text-[15px] font-medium text-dark-text">{c.fix}</p>}
                  {c.who.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {c.who.map((w) => (
                        <span key={w.id} className="inline-flex items-center gap-1 rounded-full bg-dark-bg3 px-2 py-0.5 text-[13px] text-dark-text2">
                          {w.name}
                          {c.action === "deactivate" && <button type="button" onClick={() => act(c, w.id)} className="font-semibold text-red-600 hover:underline dark:text-red-300">turn off</button>}
                        </span>
                      ))}
                    </div>
                  )}
                  {c.action === "close-signup" && <button type="button" onClick={() => act(c)} className="btn-primary mt-2 inline-flex h-8 items-center gap-1.5"><Lock size={13} /> Close sign-ups</button>}
                  {c.key === "signup" && c.tone === "good" && <button type="button" onClick={() => void saveSettings({ signup: "open" })} className="mt-2 text-[15px] text-dark-text3 underline">Open sign-ups again</button>}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <Invite />

      <section className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
        <div className="flex flex-wrap items-center gap-2 border-b border-dark-border px-4 py-3">
          <h2 className="text-[15px] font-bold text-dark-text">People</h2>
          <span className="text-[15px] text-dark-text3">Click a dashboard to switch it: off → can see → can change. Employees see nothing here until you give it.</span>
        </div>
        <ul className="divide-y divide-dark-border">{data.users.map((u) => <Person key={u.id} u={u} />)}</ul>
      </section>

      <section className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
        <button type="button" onClick={() => setShowLog((v) => !v)} className="flex w-full items-center gap-2 px-4 py-3 text-left text-[15px] font-bold text-dark-text">
          {showLog ? <ChevronDown size={15} /> : <ChevronRight size={15} />} Activity log <span className="text-[15px] font-normal text-dark-text3">sign-ins, refused requests and every change on the new dashboards · latest {data.activity.length}</span>
        </button>
        {showLog && (
          <div className="max-h-[420px] overflow-auto border-t border-dark-border">
            <table className="w-full text-[15px]">
              <tbody>
                {data.activity.map((a) => (
                  <tr key={a.id} className="border-t border-dark-border first:border-0">
                    <td className="whitespace-nowrap px-4 py-1.5 text-dark-text3">{when(a.at)}</td>
                    <td className="px-2 py-1.5 font-medium text-dark-text">{a.user_name || "–"}</td>
                    <td className={`px-2 py-1.5 ${a.action === "refused" || a.action === "sign-in failed" ? "font-semibold text-red-600 dark:text-red-300" : "text-dark-text2"}`}>{a.action}</td>
                    <td className="px-2 py-1.5 text-dark-text2">{a.page}</td>
                    <td className="px-4 py-1.5 text-dark-text3">{a.detail}</td>
                  </tr>
                ))}
                {data.activity.length === 0 && <tr><td className="px-4 py-4 text-dark-text3">Nothing yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Person({ u }: { u: AccessUser }) {
  const [save] = useSaveGrantsMutation();
  const [setActive] = useSetActiveMutation();
  const [open, setOpen] = useState(false);
  const admin = u.role === "admin";
  const cycle = (slug: string) => {
    const cur = u.grants[slug];
    const next: Grant | { level: null } = !cur ? { level: "view", hidden_tabs: [] } : cur.level === "view" ? { level: "edit", hidden_tabs: cur.hidden_tabs } : { level: null };
    void save({ userId: u.id, grants: { [slug]: next } });
  };
  const toggleTab = (slug: string, tab: string) => {
    const cur = u.grants[slug];
    if (!cur) return;
    const hidden = cur.hidden_tabs.includes(tab) ? cur.hidden_tabs.filter((t) => t !== tab) : [...cur.hidden_tabs, tab];
    void save({ userId: u.id, grants: { [slug]: { level: cur.level, hidden_tabs: hidden } } });
  };
  const granted = PAGES.filter((p) => u.grants[p.slug] && p.tabs.length > 0);
  const locked = Object.values(u.grants).reduce((a, g) => a + g.hidden_tabs.length, 0);
  return (
    <li className={`px-4 py-3 ${u.active ? "" : "opacity-55"}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-[180px] flex-1">
          <div className="text-[15px] font-semibold text-dark-text">{u.name || u.email} {admin && <span className="ml-1 rounded-full bg-indigo-500/10 px-2 py-0.5 text-[13px] font-semibold text-indigo-700 dark:text-indigo-300">Admin</span>}{u.must_change_password && <span className="ml-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[13px] font-semibold text-amber-700 dark:text-amber-300">Invite not finished</span>}</div>
          <div className="text-[15px] text-dark-text3">{u.email} · last seen {when(u.last_seen)}</div>
        </div>
        <button type="button" onClick={() => void setActive({ userId: u.id, active: !u.active })} className={`h-7 rounded-full px-3 text-[15px] font-semibold ${u.active ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-dark-bg3 text-dark-text3"}`} title={u.active ? "Turn this account off" : "Turn it back on"}>
          {u.active ? "On" : "Off"}
        </button>
      </div>
      {admin ? (
        <p className="mt-1.5 text-[15px] text-dark-text3">Sees and changes everything.</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {PAGES.map((p) => {
              const g = u.grants[p.slug];
              return (
                <button key={p.slug} type="button" onClick={() => cycle(p.slug)} title={g ? (g.level === "edit" ? "Can change it. Click to remove." : "Can see it. Click to let them change it.") : "Not shown. Click to show it."}
                  className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[15px] ${g ? (g.level === "edit" ? "border-indigo-500/50 bg-indigo-500/10 font-semibold text-indigo-700 dark:text-indigo-300" : "border-emerald-500/40 bg-emerald-500/10 font-semibold text-emerald-700 dark:text-emerald-300") : "border-dark-border text-dark-text3"}`}>
                  {g ? (g.level === "edit" ? <Pencil size={11} /> : <Eye size={11} />) : null}
                  {p.title}
                </button>
              );
            })}
          </div>
          {granted.length > 0 && (
            <button type="button" onClick={() => setOpen((v) => !v)} className="mt-2 inline-flex items-center gap-1 text-[15px] font-semibold text-dark-accent">
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} <Lock size={11} /> Lock tabs{locked ? ` · ${locked} locked` : ""}
            </button>
          )}
          {open && granted.map((p) => (
            <div key={p.slug} className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-4">
              <span className="w-32 shrink-0 text-[15px] text-dark-text2">{p.title}</span>
              {p.tabs.map(([key, label]) => {
                const hidden = u.grants[p.slug].hidden_tabs.includes(key);
                return (
                  <button key={key} type="button" onClick={() => toggleTab(p.slug, key)} className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-[13px] ${hidden ? "bg-red-500/10 font-semibold text-red-700 line-through dark:text-red-300" : "bg-dark-bg3 text-dark-text2"}`} title={hidden ? "Locked. Click to show it." : "Shown. Click to lock it."}>
                    {hidden && <Lock size={10} />}{label}
                  </button>
                );
              })}
            </div>
          ))}
        </>
      )}
    </li>
  );
}

function Invite() {
  const [invite, { isLoading }] = useInviteMutation();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [done, setDone] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const send = async () => {
    setError("");
    try {
      const r = await invite({ name, email, grants: Object.fromEntries(pages.map((p) => [p, { level: "view" as const, hidden_tabs: [] }])) }).unwrap();
      setDone({ email, password: r.temp_password });
      setName("");
      setEmail("");
      setPages([]);
      setCopied(false);
    } catch (e) {
      setError((e as { data?: { detail?: string } })?.data?.detail || "Couldn't invite.");
    }
  };
  const text = done ? `Sign in at ${window.location.origin}/login\nEmail: ${done.email}\nTemporary password: ${done.password}\nYou'll be asked to choose your own password.` : "";
  return (
    <section className="rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
      <h2 className="mb-2 flex items-center gap-2 text-[15px] font-bold text-dark-text"><UserPlus size={15} /> Invite an employee</h2>
      <div className="flex flex-wrap gap-2">
        <input id="invite-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="input-field h-9 min-w-[160px] flex-1" />
        <input id="invite-email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" type="email" className="input-field h-9 min-w-[200px] flex-1" />
        <button type="button" disabled={isLoading || !name.trim() || !email.includes("@")} onClick={() => void send()} className="btn-primary h-9 disabled:opacity-40">{isLoading ? "Inviting…" : "Invite"}</button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-[15px] text-dark-text3">They will see:</span>
        {PAGES.map((p) => {
          const on = pages.includes(p.slug);
          return <button key={p.slug} type="button" onClick={() => setPages(on ? pages.filter((x) => x !== p.slug) : [...pages, p.slug])} className={`h-7 rounded-lg border px-2 text-[15px] ${on ? "border-emerald-500/40 bg-emerald-500/10 font-semibold text-emerald-700 dark:text-emerald-300" : "border-dark-border text-dark-text3"}`}>{on && <Check size={11} className="mr-1 inline" />}{p.title}</button>;
        })}
      </div>
      {error && <p className="mt-2 text-[15px] text-red-600 dark:text-red-300">{error}</p>}
      {done && (
        <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
          <div className="text-[15px] font-semibold text-dark-text">Account made. Send them this; the password shows only once.</div>
          <pre className="mt-2 select-all whitespace-pre-wrap rounded-lg bg-dark-bg px-3 py-2 font-mono text-[15px] text-dark-text">{text}</pre>
          <div className="mt-2 flex gap-2">
            <button type="button" className="btn-secondary inline-flex h-8 items-center gap-1.5" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => undefined)}><Copy size={13} /> {copied ? "Copied" : "Copy"}</button>
            <button type="button" className="btn-secondary h-8" onClick={() => setDone(null)}>Done</button>
          </div>
        </div>
      )}
    </section>
  );
}
