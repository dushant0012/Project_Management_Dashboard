/**
 * The master pop-up template: one layout for every pop-up on every page.
 * Overview always comes first; the standard tabs follow in the order set here,
 * with the names given here, and any can be hidden. A page's own tabs (like
 * Wholesale's Customer info) come after Analytics and Work.
 */
import { ArrowDown, ArrowUp, Eye, EyeOff, PanelTop, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { useGetMasterLookQuery, useSaveMasterLookMutation } from "../api/v2Api";
import type { MasterPopupTab } from "../../lib/masterShared";
import type { PageLook } from "../types";

export const STANDARD_POPUP_TABS: { id: string; label: string; desc: string }[] = [
  { id: "analytics", label: "Analytics", desc: "Each number as a line chart, all lines, pie, cards or list; 1st / 2nd / 3rd switches" },
    { id: "product-task-steps", label: "Subtasks", desc: "The 3rd overview: subtasks as a sheet / board / list, plus reports & activity (Work and Activity live here now)" },
  { id: "product-task-checklist", label: "Checklist", desc: "Simple ticks on the record's task" },
  { id: "product-task-files", label: "Files & Sheets", desc: "Links, Sheets, images and videos" },
];

function layoutFrom(saved: MasterPopupTab[] | undefined): MasterPopupTab[] {
  const known = (saved ?? []).filter((t) => STANDARD_POPUP_TABS.some((s) => s.id === t.id));
  return [...known, ...STANDARD_POPUP_TABS.filter((s) => !known.some((t) => t.id === s.id)).map((s) => ({ id: s.id, place: "tab" as const, hidden: false }))];
}

export function PopupTemplatePanel({ canEdit, onPreview }: { canEdit: boolean; onPreview: () => void }) {
  const { data } = useGetMasterLookQuery();
  const [save, { isLoading }] = useSaveMasterLookMutation();
  const saved = data?.design?.popupTabs;
  const [tabs, setTabs] = useState<MasterPopupTab[]>(() => layoutFrom(saved));
  const [open, setOpen] = useState(true);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => setTabs(layoutFrom(saved)), [saved]);
  const dirty = JSON.stringify(tabs) !== JSON.stringify(layoutFrom(saved));
  const edit = (id: string, patch: Partial<MasterPopupTab>) => setTabs((list) => list.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const move = (i: number, by: number) =>
    setTabs((list) => {
      const next = [...list];
      const [t] = next.splice(i, 1);
      next.splice(i + by, 0, t);
      return next;
    });
  const publish = async (list: MasterPopupTab[] | undefined) => {
    const { _updated_at, _updated_by, ...rest } = (data ?? {}) as PageLook;
    const others = (saved ?? []).filter((t) => !STANDARD_POPUP_TABS.some((s) => s.id === t.id));
    setNotice(null);
    try {
      await save({ ...rest, design: { ...(rest.design ?? {}), popupTabs: list ? [...list, ...others] : others.length ? others : undefined } }).unwrap();
      setNotice({ text: "Saved. Every pop-up on every page now uses this layout.", ok: true });
    } catch {
      setNotice({ text: "Could not save. You need edit rights on Products.", ok: false });
    }
  };
  const btn = "grid h-7 w-7 place-items-center rounded-md text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-30";
  return (
    <div className="rounded-xl border border-dark-border bg-dark-bg2">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 text-left">
          <PanelTop size={16} className="text-dark-text3" />
          <span className="text-[15px] font-semibold text-dark-text">Master template · pop-up</span>
        </button>
        <span className="text-[15px] text-dark-text3">Every pop-up on every page comes from this one template. Change it here and they all change.</span>
        <span className="ml-auto flex gap-2">
          <button type="button" onClick={onPreview} className="btn-secondary h-8">Open preview</button>
          <button type="button" onClick={() => setOpen((o) => !o)} className="text-[15px] font-semibold text-dark-accent">{open ? "Hide" : "Edit"}</button>
        </span>
      </div>
      {open && (
        <div className="border-t border-dark-border px-4 py-3">
          <ol className="space-y-1.5">
            <li className="flex items-center gap-3 rounded-lg bg-dark-bg px-3 py-2 text-[15px]">
              <span className="w-5 text-center text-[13px] text-dark-text3">1</span>
              <span className="font-medium text-dark-text">Overview</span>
              <span className="text-[15px] text-dark-text3">Starts empty; numbers switched on from Analytics show here</span>
              <span className="ml-auto text-[13px] text-dark-text3">Always first</span>
            </li>
            <li className="px-3 text-[13px] text-dark-text3">A page's own tabs (e.g. Customer info) come after Work.</li>
            {tabs.map((t, i) => {
              const info = STANDARD_POPUP_TABS.find((s) => s.id === t.id)!;
              return (
                <li key={t.id} className={`flex flex-wrap items-center gap-3 rounded-lg bg-dark-bg px-3 py-2 text-[15px] ${t.hidden ? "opacity-50" : ""}`}>
                  <span className="w-5 text-center text-[13px] text-dark-text3">{i + 2}</span>
                  <input
                    value={t.label ?? ""}
                    placeholder={info.label}
                    disabled={!canEdit}
                    maxLength={60}
                    aria-label={`Name for ${info.label}`}
                    onChange={(e) => edit(t.id, { label: e.target.value.trim() ? e.target.value : undefined })}
                    className="h-8 w-40 rounded-md border border-dark-border bg-dark-bg2 px-2 text-[15px] font-medium text-dark-text outline-none focus:border-dark-accent/60"
                  />
                  <span className="min-w-0 flex-1 truncate text-[15px] text-dark-text3">{info.desc}</span>
                  <span className="flex items-center">
                    <button type="button" disabled={!canEdit} onClick={() => edit(t.id, { hidden: !t.hidden })} className={btn} aria-label={t.hidden ? `Show ${info.label}` : `Hide ${info.label}`} title={t.hidden ? "Show" : "Hide"}>
                      {t.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                    <button type="button" disabled={!canEdit || i === 0} onClick={() => move(i, -1)} className={btn} aria-label={`Move ${info.label} up`}><ArrowUp size={14} /></button>
                    <button type="button" disabled={!canEdit || i === tabs.length - 1} onClick={() => move(i, 1)} className={btn} aria-label={`Move ${info.label} down`}><ArrowDown size={14} /></button>
                  </span>
                </li>
              );
            })}
          </ol>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {notice && <span role={notice.ok ? "status" : "alert"} className={`text-[15px] ${notice.ok ? "text-emerald-600 dark:text-emerald-300" : "text-red-500"}`}>{notice.text}</span>}
            <span className="ml-auto flex gap-2">
              {saved?.some((t) => STANDARD_POPUP_TABS.some((s) => s.id === t.id)) && (
                <button type="button" disabled={!canEdit || isLoading} onClick={() => void publish(undefined)} className="btn-secondary inline-flex h-8 items-center gap-1"><RotateCcw size={13} /> Standard layout</button>
              )}
              <button type="button" disabled={!canEdit || !dirty || isLoading} onClick={() => void publish(tabs)} className="btn-primary h-8 disabled:opacity-40">{isLoading ? "Saving…" : "Save for every pop-up"}</button>
            </span>
          </div>
          {!canEdit && <p className="mt-2 text-[15px] text-dark-text3">Ask someone who can edit Products to change the pop-up template.</p>}
        </div>
      )}
    </div>
  );
}
