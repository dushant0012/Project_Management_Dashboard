/*
 * Audit Template › Customize. The Audit Template's own editor: it is built the same way as Task Template's
 * (the pop-up frame, a side panel of sections, live preview, review before publishing) and reuses its design
 * data (ACCENTS, PRESETS, CHOICES, normalize…) and its td-* styles, but it is a separate component, so
 * Task Template's editor and Task Management's design are never touched by anything done here.
 * Publish saves the shared Audit Template design that every audit-style page shows.
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowDown, ArrowLeft, ArrowUp, Check, Columns3, Eye, EyeOff, Gauge, Layers, LayoutList, LayoutTemplate, ListChecks, Paintbrush, PanelRight, PanelsTopLeft,
  Plus, RotateCcw, Rows3, TriangleAlert, X,
} from "lucide-react";
import { WorkPopup } from "../../task_management/popup/WorkPopup";
import {
  ACCENTS, CARD_FIELDS, CHOICES, PAGE_HINTS, POPUP_LAYOUTS, PRESETS, SWITCHES,
  describeChanges, normalize, sameDesign, type PopupTab, type TaskDesign,
} from "../../task_template/design/design";
import { AUDIT_VOCAB } from "./auditVocab";

export type Section = "looks" | "page" | "look" | "sheet" | "board" | "card" | "glance" | "popup" | "tabs" | "overview";
export type PreviewMode = "board" | "sheet";
type Mode = PreviewMode | "page";
type SectionDef = { key: Section; group: string; label: string; short: string; hint: string; icon: typeof Paintbrush; color: string; keys: (keyof TaskDesign)[]; preview: Mode };

const SECTIONS: SectionDef[] = [
  { key: "looks", group: "Start", label: "Ready-made looks", short: "A whole look in one click", hint: "Pick a whole look in one click; every setting can still be changed after.", icon: LayoutTemplate, color: "#FF7575", keys: [], preview: "page" },
  { key: "page", group: "Main page", label: "Page look", short: "Canvas, header, tabs, panel", hint: "The page around the checks: its canvas, header, tabs, the category rail, the open category and the toolbar.", icon: PanelsTopLeft, color: "#0AA5A0", keys: ["canvas", "header", "tabstyle", "panel", "active", "toolbar"], preview: "page" },
  { key: "look", group: "Board & Sheet", label: "Colour & status", short: "Accent, groups, pills", hint: "Accent colour, group colour, status pills, and how late and done checks show.", icon: Paintbrush, color: "#FDAB3D", keys: ["accent", "groups", "pills", "late", "done"], preview: "board" },
  { key: "glance", group: "Board & Sheet", label: "Work at a glance", short: "Lights, next step, countdown", hint: "What a check's card and Sheet row tell you without opening it.", icon: Gauge, color: "#FF7575", keys: ["show"], preview: "board" },
  { key: "sheet", group: "Board & Sheet", label: "Sheet", short: "Rows and lines", hint: "How rows and lines look in the Sheet view.", icon: Rows3, color: "#64748B", keys: ["rows", "stripes", "lines"], preview: "sheet" },
  { key: "board", group: "Board & Sheet", label: "Board", short: "Cards and columns", hint: "Room inside each card, the width of each column and the card's edge.", icon: Columns3, color: "#00C875", keys: ["cards", "columns", "edge"], preview: "board" },
  { key: "card", group: "Board & Sheet", label: "Card fields", short: "What a card shows", hint: "What every Board card shows. The check's pop-up always has everything.", icon: ListChecks, color: "#E8697D", keys: ["card"], preview: "board" },
  { key: "popup", group: "Check pop-up", label: "Pop-up layout", short: "Centre, side or full screen", hint: "Where a check opens when it is clicked. Every tab and field is there in each layout.", icon: PanelRight, color: "#64748B", keys: ["popup"], preview: "board" },
  { key: "tabs", group: "Check pop-up", label: "Pop-up tabs", short: "Order, show, add blocks", hint: "The check pop-up's tabs for everyone: their order, which show, which sit inside the Overview. A person's own Tabs layout still wins for them.", icon: Layers, color: "#0AA5A0", keys: ["tabs"], preview: "board" },
  { key: "overview", group: "Check pop-up", label: "Overview & details", short: "Tiles, details, notes", hint: "What the pop-up's Overview shows: its tiles, details and notes.", icon: LayoutList, color: "#00C875", keys: ["sections", "fields"], preview: "board" },
];
const POPUP_SECTIONS: Section[] = ["popup", "tabs", "overview"];
const PAGE_KEYS = ["canvas", "header", "tabstyle", "panel", "active", "toolbar"] as const;
const defaultTabs = (): PopupTab[] => AUDIT_VOCAB.standard.map((id) => ({ id, place: "tab", hidden: false }));

/** Arrow keys move the choice, as in any radio group or tab list; the picked one is the only Tab stop. */
function arrowKeys<T>(event: KeyboardEvent<HTMLElement>, values: T[], value: T, pick: (next: T) => void) {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const index = (Math.max(0, values.indexOf(value)) + step + values.length) % values.length;
  pick(values[index]);
  event.currentTarget.querySelectorAll<HTMLElement>("[role=radio], [role=tab]")[index]?.focus();
}

function Segmented({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="td-seg" onKeyDown={(event) => arrowKeys(event, options.map((option) => option.value), value, onChange)}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="td-switch" onClick={() => onChange(!checked)}><span aria-hidden /></button>;
}

/** A setting: its name and hint, then the control (beside them, or under them when narrow or `stacked`). */
function Row({ label, hint, stacked, children }: { label: string; hint?: string; stacked?: boolean; children: ReactNode }) {
  return (
    <div className={`td-row${stacked ? " stacked" : ""}`}>
      <div className="td-row-text"><div className="td-row-label">{label}</div>{hint && <div className="td-row-hint">{hint}</div>}</div>
      <div className="td-row-control">{children}</div>
    </div>
  );
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className="td-group"><h4>{title}{note && <small>{note}</small>}</h4>{children}</section>;
}

// The thumbnails' two columns.
const THUMB_COLUMNS = [{ color: "#87909E", cards: 2 }, { color: "#4466FF", cards: 1 }];

/** A whole look in miniature: the rail, the page's header, tabs and toolbar, and a board, all from the design's own settings. */
function Thumb({ design }: { design: TaskDesign }) {
  const accent = ACCENTS.find((item) => item.value === design.accent)?.swatch ?? ACCENTS[ACCENTS.length - 1].swatch;
  const label = (color: string): CSSProperties => design.pills === "soft" ? { background: `color-mix(in srgb, ${color} 18%, transparent)` }
    : design.pills === "outline" ? { boxShadow: `inset 0 0 0 1px ${color}` } : { background: color };
  const pad = design.cards === "compact" ? 3 : design.cards === "roomy" ? 6 : 4;
  const look = ["canvas", "header", "tabstyle", "panel", "active", "toolbar"].map((key) => `tp-${key}-${(design as Record<string, string | undefined>)[key] ?? "default"}`).join(" ");
  return (
    <span className={`tp ${look}`} style={{ "--tp-a": accent } as CSSProperties} aria-hidden>
      <span className="tp-side"><i /><i className="on" /><i /><i /></span>
      <span className="tp-page">
        <span className="tp-head"><b /><span className="tp-tools"><i /><i /></span></span>
        <span className="tp-tabs"><i className="on" /><i /><i /></span>
        <span className="tp-board">
          {THUMB_COLUMNS.map((column) => (
            <span key={column.color} className="tp-col" style={{ background: design.groups === "plain" ? undefined : `color-mix(in srgb, ${column.color} ${design.groups === "tint" ? 16 : 8}%, transparent)` }}>
              <span className="tp-label" style={label(column.color)} />
              {Array.from({ length: column.cards }, (_, index) => (
                <span key={index} className="tp-card" style={{ padding: pad, boxShadow: design.edge === "column" ? `inset 2px 0 0 ${column.color}` : undefined }}>
                  <span className="tp-line" /><span className="tp-line short" style={{ background: accent }} />
                  {design.show?.due && <span className="tp-due" />}
                </span>
              ))}
            </span>
          ))}
        </span>
      </span>
    </span>
  );
}

/** A check pop-up over the board, from the design's layout, tabs and Overview parts. */
function PopupMock({ design, named = false }: { design: TaskDesign; named?: boolean }) {
  const layout = design.popup ?? "center";
  const layoutTabs = (design.tabs ?? defaultTabs()).filter((tab) => !tab.hidden);
  const tabs = layoutTabs.filter((tab) => tab.place === "tab");
  const shows = (part: string) => design.sections?.[part as keyof NonNullable<TaskDesign["sections"]>] !== false;
  const fields = AUDIT_VOCAB.fields.filter((field) => design.fields?.[field.value] !== false).length;
  return (
    <>
      <span className={`td-pop-scrim ${layout}`} aria-hidden />
      <span className={`td-pop-mock ${layout}`} aria-hidden>
        <span className="td-pop-top"><i className="crumb" /><X size={12} /></span>
        <i className="title" />
        <span className="td-pop-tabs">{tabs.map((tab, index) => <b key={tab.id} className={index === 0 ? "on" : ""}>{named ? AUDIT_VOCAB.blocks[tab.id]?.label : null}</b>)}</span>
        <span className="td-pop-body">
          {shows("tiles") && <span className="td-pop-lights"><u style={{ background: "#00C875" }} /><u style={{ background: "#FDAB3D" }} /><u style={{ background: "#FF7575" }} /></span>}
          {shows("details") && fields > 0 && <span className="td-pop-fields">{Array.from({ length: fields }, (_, index) => <i key={index} />)}</span>}
          {shows("notes") && <span className="td-pop-split one"><i /></span>}
          {layoutTabs.filter((tab) => tab.place === "overview").map((tab) => <span key={tab.id} className="td-pop-inov">{named ? AUDIT_VOCAB.blocks[tab.id]?.label : null}</span>)}
        </span>
      </span>
    </>
  );
}

const when = (stamp: string | null) => {
  if (!stamp) return "";
  const date = new Date(`${stamp.replace(" ", "T")}Z`); // the server keeps UTC without a zone
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

export function AuditCustomizeModal({ draft, published, canPublish, ready, updatedBy, updatedAt, preview, pagePreview, onDraft, onPublish, onClose, onCompare, subject = "Audit Template", crumb = "Audit Template", sizeKey = "tdo.audit_template.customizeSize.v3" }: {
  /** Whose design this is (the words in the pop-up). */
  subject?: string; crumb?: string; sizeKey?: string;
  draft: TaskDesign; published: TaskDesign; canPublish: boolean; ready: boolean; updatedBy: string | null; updatedAt: string | null;
  /** The Board or Sheet sample, drawn with the draft. */
  preview: (mode: PreviewMode) => ReactNode;
  /** The audit page in miniature (the Page preview). */
  pagePreview: ReactNode;
  /** A value, or a function of the newest draft (so quick clicks never undo each other); a state setter fits. */
  onDraft: (next: TaskDesign | ((current: TaskDesign | null) => TaskDesign)) => void;
  /** Resolves once the design is saved; throws the server's words otherwise. */
  onPublish: (design: TaskDesign) => Promise<void>;
  onClose: () => void;
  /** Held down: the page and preview show what the Audit Template has now; let go: the draft again. */
  onCompare: (showingPublished: boolean) => void;
}) {
  const vocab = AUDIT_VOCAB;
  const [section, setSection] = useState<Section>("looks");
  const [mode, setMode] = useState<Mode>("page");
  const [comparing, setComparing] = useState(false);
  const [step, setStep] = useState<"edit" | "review">("edit");
  // Closing with unpublished changes, or Reset, asks first: a banner across the top with two answers.
  const [confirm, setConfirm] = useState<"close" | "reset" | null>(null);
  const asked = useRef<HTMLElement | null>(null);
  const ask = (what: "close" | "reset") => { asked.current = document.activeElement as HTMLElement | null; setConfirm(what); };
  const keep = () => { setConfirm(null); requestAnimationFrame(() => { if (asked.current?.isConnected) asked.current.focus(); }); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const compare = (on: boolean) => { setComparing(on); onCompare(on); };
  const changes = describeChanges(published, draft);
  const dirty = !sameDesign(published, draft);
  /** A change to the draft, from a patch or from the newest draft. */
  const set = (patch: Partial<TaskDesign> | ((current: TaskDesign) => Partial<TaskDesign>)) => {
    setError(""); setStep("edit"); setConfirm(null);
    onDraft((current) => { const base = current ?? {}; return { ...base, ...(typeof patch === "function" ? patch(base) : patch) }; });
  };
  /** A whole design at once (a ready-made look, or {} for the Audit Template's default). */
  const apply = (design: TaskDesign) => { setError(""); setStep("edit"); setConfirm(null); onDraft(design); };
  const reset = () => apply({});
  const open = (next: Section) => { setSection(next); setStep("edit"); setMode(SECTIONS.find((item) => item.key === next)!.preview); };
  // Every way out (the X, Close, Escape, the backdrop) asks first while there are unpublished changes; asked again, it means "keep editing".
  const close = () => (confirm ? keep() : dirty ? ask("close") : onClose());
  // Reloading or closing the tab gets the browser's own "Leave site?" while there are unpublished changes.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const publish = async () => {
    setBusy(true);
    setError("");
    try { await onPublish(draft); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Couldn't publish. Please try again."); setStep("edit"); }
    finally { setBusy(false); }
  };

  // A section's badge: its settings that differ from what the Audit Template has now.
  const a = normalize(published), b = normalize(draft);
  const changedIn = (keys: (keyof TaskDesign)[]) => keys.reduce((n, key) => {
    if (key === "card") return n + CARD_FIELDS.filter((field) => (a.card?.[field.value] ?? true) !== (b.card?.[field.value] ?? true)).length;
    if (key === "show") return n + vocab.extras.filter((extra) => Boolean(a.show?.[extra.value]) !== Boolean(b.show?.[extra.value])).length;
    if (key === "sections") return n + vocab.parts.filter((part) => (a.sections?.[part.value] ?? true) !== (b.sections?.[part.value] ?? true)).length;
    if (key === "fields") return n + vocab.fields.filter((field) => (a.fields?.[field.value] ?? true) !== (b.fields?.[field.value] ?? true)).length;
    return n + Number(JSON.stringify(a[key]) !== JSON.stringify(b[key]));
  }, 0);
  const current = SECTIONS.find((item) => item.key === section)!;
  const choice = (key: keyof typeof CHOICES, fallback: string) => (
    <Segmented label={CHOICES[key].label} value={(draft[key] as string | undefined) ?? fallback} options={CHOICES[key].options} onChange={(value) => set({ [key]: value } as Partial<TaskDesign>)} />
  );
  const accent = ACCENTS.find((item) => item.value === draft.accent) ?? ACCENTS[ACCENTS.length - 1];
  const live = ACCENTS.find((item) => item.value === published.accent) ?? ACCENTS[ACCENTS.length - 1];
  const groups = [...new Set(SECTIONS.map((item) => item.group))];

  // Pop-up tabs: the draft's own list, or the standard one.
  const tabs = draft.tabs ?? defaultTabs();
  const setTabs = (next: (current: PopupTab[]) => PopupTab[]) => set((d) => ({ tabs: next(d.tabs ?? defaultTabs()) }));
  const editTab = (id: string, patch: Partial<PopupTab>) => setTabs((list) => list.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)));
  const moveTab = (index: number, by: number) => setTabs((list) => {
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    return next;
  });
  const addable = Object.keys(vocab.blocks).filter((id) => !tabs.some((tab) => tab.id === id));

  const footer = (
    <div className="td-foot">
      {step === "review"
        ? <button type="button" className="td-link" onClick={() => setStep("edit")}><ArrowLeft size={14} aria-hidden />Back to editing</button>
        : <button type="button" className="td-link" disabled={sameDesign(draft, {})} onClick={() => (dirty ? ask("reset") : reset())}><RotateCcw size={13} aria-hidden />Reset to {subject}'s default</button>}
      <div className="td-foot-actions">
        {error
          ? <span role="alert" className="tm-fielderr !m-0 font-medium">{error}</span>
          : <span aria-live="polite" className="td-foot-note">{!canPublish ? `Only ${subject} editors can publish.` : dirty ? `${changes.length} ${changes.length === 1 ? "change" : "changes"} not published yet` : `Same as ${subject}`}</span>}
        <button type="button" className="tm-btn ghost" onClick={close}>Close</button>
        {step === "review"
          ? <button type="button" className="tm-btn" disabled={busy} onClick={() => void publish()}>{busy ? "Publishing…" : "Publish now"}</button>
          : <button type="button" className="tm-btn" disabled={!dirty || !canPublish || !ready} onClick={() => setStep("review")}>Publish to {subject}</button>}
      </div>
    </div>
  );

  const banner = confirm && (
    <div role="alertdialog" aria-labelledby="td-alert-title" aria-describedby="td-alert-text" className="td-alert">
      <span className="td-alert-icon" aria-hidden><TriangleAlert size={18} /></span>
      <div className="td-alert-text">
        <div id="td-alert-title" className="td-alert-title">{confirm === "close" ? "Close without publishing?" : `Reset to ${subject}'s default?`}</div>
        <div id="td-alert-text" className="td-alert-sub">{confirm === "close"
          ? `Your ${changes.length} unpublished ${changes.length === 1 ? "change" : "changes"} will be lost. ${subject} stays as it is now.`
          : `Every setting goes back to ${subject}'s own design, and your ${changes.length} unpublished ${changes.length === 1 ? "change is" : "changes are"} cleared.`}</div>
      </div>
      <div className="td-alert-actions">
        <button type="button" className="td-alert-btn" onClick={keep} autoFocus>{confirm === "close" ? "Keep editing" : "Keep my changes"}</button>
        <button type="button" className="td-alert-btn danger" onClick={confirm === "close" ? onClose : () => { setConfirm(null); reset(); }}>{confirm === "close" ? "Discard changes" : "Reset to default"}</button>
      </div>
    </div>
  );

  return (
    <WorkPopup ariaLabel={`Customize ${subject}`} onClose={close} sizeStorageKey={sizeKey}
      review={{ kind: "customize", label: "Customize" }} tabs={[]} activeTab={section} onTab={(key) => open(key as Section)} tabsHidden
      crumbs={<><span>{crumb}</span><span aria-hidden>›</span><span>Customize</span></>}
      kind={<span className="tm-pillbtn"><Paintbrush size={13} aria-hidden />Design</span>}
      title={<h2 className="tm-ttl">Customize {subject}</h2>}
      footer={footer}>
      <div className="td-frame">
        {banner}
        <div className="td-shell">
          <nav className="td-side" aria-label="Customize sections">
            <div role="tablist" aria-orientation="vertical" className="td-side-list" onKeyDown={(event) => arrowKeys(event, SECTIONS.map((item) => item.key), section, open)}>
              {groups.map((group) => (
                <div key={group} className="td-side-group" role="presentation">
                  <div className="td-side-title" role="presentation">{group}</div>
                  {SECTIONS.filter((item) => item.group === group).map((item) => {
                    const Icon = item.icon;
                    const on = section === item.key;
                    const count = changedIn(item.keys);
                    return (
                      <button key={item.key} type="button" role="tab" id={`td-tab-${item.key}`} aria-selected={on} aria-controls="td-panel" tabIndex={on ? 0 : -1}
                        className="td-side-item" style={{ "--sc": item.color } as CSSProperties} onClick={() => open(item.key)}>
                        <span className="td-side-icon"><Icon size={15} aria-hidden /></span>
                        <span className="td-side-text"><span className="td-side-label">{item.label}</span><span className="td-side-short">{item.short}</span></span>
                        {count > 0 && <span className="td-side-count" aria-label={`${count} unpublished ${count === 1 ? "change" : "changes"}`}>{count}</span>}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="td-side-live">
              <div className="td-side-live-title"><span className="td-dot" aria-hidden />Live on {subject}</div>
              <div className="td-side-live-accent"><span style={{ backgroundColor: live.swatch }} aria-hidden />{live.label}</div>
              <p>{updatedBy ? `Published by ${updatedBy}${when(updatedAt) ? `, ${when(updatedAt)}` : ""}` : "Its own design: nothing published yet."}</p>
            </div>
          </nav>

          <div className="td-main" id="td-panel" role="tabpanel" aria-labelledby={`td-tab-${section}`}>
            <div className="td-layout">
              <div className="td-grid">
                <div className="td-settings">
                  <header className="td-main-head">
                    <span className="td-main-group">{step === "review" ? "Publish" : current.group}</span>
                    <h3>{step === "review" ? "Review and publish" : current.label}</h3>
                    <p>{step === "review" ? `These changes reach ${subject} for everyone. Checks and boards stay as they are, and each person keeps their own filters, sort and columns.` : current.hint}</p>
                  </header>
                  {step === "review" ? (
                    <Group title={`${changes.length} ${changes.length === 1 ? "change" : "changes"}`}>
                      <ul>{changes.map((line) => <li key={line} className="td-change"><Check size={14} aria-hidden />{line}</li>)}</ul>
                    </Group>
                  ) : (
                    <>
                      {section === "looks" && (
                        <div className="td-presets">
                          {PRESETS.map((look) => {
                            const design = look.design;
                            const on = sameDesign(draft, design);
                            return (
                              <button key={look.key} type="button" className="td-preset" aria-pressed={on} onClick={() => apply(design)}>
                                <Thumb design={design} />
                                <span className="td-preset-name">{look.label}{on && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
                                <span className="td-preset-desc">{look.key === "current" ? look.elsewhere ?? look.description : look.description}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {section === "page" && PAGE_KEYS.map((key) => {
                        const value = (draft[key] as string | undefined) ?? CHOICES[key].options[0].value;
                        return (
                          <Group key={key} title={key === "panel" ? "Category rail" : CHOICES[key].label}>
                            <div role="radiogroup" aria-label={CHOICES[key].label} className="td-cards"
                              onKeyDown={(event) => arrowKeys(event, CHOICES[key].options.map((option) => option.value), value, (next) => set({ [key]: next } as Partial<TaskDesign>))}>
                              {CHOICES[key].options.map((option) => {
                                const on = option.value === value;
                                return (
                                  <button key={option.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className="td-preset"
                                    onClick={() => set({ [key]: option.value } as Partial<TaskDesign>)}>
                                    <Thumb design={{ ...draft, [key]: option.value }} />
                                    <span className="td-preset-name">{option.label}{on && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
                                    <span className="td-preset-desc">{PAGE_HINTS[key][option.value]}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </Group>
                        );
                      })}
                      {section === "look" && (
                        <>
                          <Group title="Colour">
                            <Row label="Accent colour" hint="Buttons, the open tab, selected items and focus rings" stacked>
                              <div className="td-swatches">
                                <div role="radiogroup" aria-label="Accent colour" onKeyDown={(event) => arrowKeys(event, ACCENTS.map((item) => item.value), draft.accent, (value) => set({ accent: value }))}>
                                  {ACCENTS.map((item) => {
                                    const on = item.value === draft.accent;
                                    return (
                                      <button key={item.label} type="button" role="radio" aria-checked={on} aria-label={item.label} title={item.label} tabIndex={on ? 0 : -1}
                                        onClick={() => set({ accent: item.value })} style={{ backgroundColor: item.swatch }}>
                                        {on && <Check size={14} strokeWidth={3} aria-hidden />}
                                      </button>
                                    );
                                  })}
                                </div>
                                <span>{accent.label}</span>
                              </div>
                            </Row>
                            <Row label="Group colour" hint="How a category's colour marks its rows and columns">{choice("groups", "bar")}</Row>
                          </Group>
                          <Group title="Status">
                            <Row label="Status pills" hint="Error, Warning, Passed and the Board's column names">{choice("pills", "solid")}</Row>
                          </Group>
                          <Group title="What needs attention">
                            <Row label="Errors & late checks" hint="A red edge and a faint red wash on checks in Error or past their next check, on cards and Sheet rows">{choice("late", "subtle")}</Row>
                            <Row label="Done cards" hint="Passed cards fade on the Board so open work reads first">{choice("done", "normal")}</Row>
                          </Group>
                        </>
                      )}
                      {section === "glance" && (
                        <Group title="On every card and Sheet row" note="Each shows only when the check has it">
                          {vocab.extras.map((extra) => (
                            <Row key={extra.value} label={extra.label} hint={extra.hint}>
                              <Toggle label={extra.label} checked={Boolean(draft.show?.[extra.value])} onChange={(on) => set((d) => ({ show: { ...d.show, [extra.value]: on } }))} />
                            </Row>
                          ))}
                        </Group>
                      )}
                      {section === "sheet" && (
                        <Group title="Rows and columns">
                          <Row label="Row height">{choice("rows", "normal")}</Row>
                          <Row label={SWITCHES.stripes} hint="Every other row slightly shaded"><Toggle label={SWITCHES.stripes} checked={draft.stripes !== false} onChange={(stripes) => set({ stripes })} /></Row>
                          <Row label={SWITCHES.lines} hint="Lines between the columns"><Toggle label={SWITCHES.lines} checked={draft.lines !== false} onChange={(lines) => set({ lines })} /></Row>
                        </Group>
                      )}
                      {section === "board" && (
                        <Group title="Cards and columns">
                          <Row label="Card spacing" hint="Room inside each card">{choice("cards", "normal")}</Row>
                          <Row label="Column width" hint="Wider columns show more of each check's name">{choice("columns", "normal")}</Row>
                          <Row label="Card edge" hint="A thin strip in the colour of the card's column">{choice("edge", "none")}</Row>
                        </Group>
                      )}
                      {section === "card" && (
                        <Group title="Shown on every card">
                          {CARD_FIELDS.map((field) => (
                            <Row key={field.value} label={field.label} hint={field.hint}>
                              <Toggle label={field.label} checked={draft.card?.[field.value] !== false} onChange={(on) => set((d) => ({ card: { ...d.card, [field.value]: on } }))} />
                            </Row>
                          ))}
                        </Group>
                      )}
                      {section === "popup" && (
                        <div role="radiogroup" aria-label="Check pop-up layout" className="td-presets"
                          onKeyDown={(event) => arrowKeys(event, POPUP_LAYOUTS.map((layout) => layout.value), draft.popup ?? "center", (popup) => set({ popup }))}>
                          {POPUP_LAYOUTS.map((layout) => {
                            const on = (draft.popup ?? "center") === layout.value;
                            return (
                              <button key={layout.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className="td-preset" onClick={() => set({ popup: layout.value })}>
                                <span className="td-screen" aria-hidden><span className="td-screen-board"><i /><i /><i /></span><PopupMock design={{ ...draft, popup: layout.value }} /></span>
                                <span className="td-preset-name">{layout.label}{on && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
                                <span className="td-preset-desc">{layout.description}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {section === "tabs" && (
                        <>
                          <Group title="Tabs, in order" note={draft.tabs ? "Custom layout" : "Standard layout"}>
                            <ol className="td-tabs">
                              {tabs.map((tab, index) => {
                                const block = vocab.blocks[tab.id];
                                if (!block) return null;
                                const locked = index === 0;
                                return (
                                  <li key={tab.id} className={`td-tab${tab.hidden ? " off" : ""}`}>
                                    {/* Every tab the same: its name and the show / move / remove buttons, then one line of options under it. */}
                                    <div className="td-tab-head">
                                      <span className="td-tab-icon" aria-hidden>{block.icon}</span>
                                      <span className="td-row-text"><span className="td-row-label">{block.label}</span><span className="td-row-hint">{block.desc}</span></span>
                                      {locked ? <span className="td-tab-lock">Always first</span> : (
                                        <span className="td-tab-acts">
                                          <button type="button" className="td-icon-btn" aria-label={tab.hidden ? `Show ${block.label}` : `Hide ${block.label}`} title={tab.hidden ? "Show" : "Hide"}
                                            onClick={() => editTab(tab.id, { hidden: !tab.hidden })}>{tab.hidden ? <EyeOff size={15} /> : <Eye size={15} />}</button>
                                          <button type="button" className="td-icon-btn" aria-label={`Move ${block.label} up`} title="Move up" disabled={index <= 1} onClick={() => moveTab(index, -1)}><ArrowUp size={15} /></button>
                                          <button type="button" className="td-icon-btn" aria-label={`Move ${block.label} down`} title="Move down" disabled={index === tabs.length - 1} onClick={() => moveTab(index, 1)}><ArrowDown size={15} /></button>
                                          {/* An added block can be removed; a standard tab keeps the slot empty so every row's buttons line up. */}
                                          {vocab.standard.includes(tab.id) ? <span className="td-icon-slot" aria-hidden /> : (
                                            <button type="button" className="td-icon-btn danger" aria-label={`Remove ${block.label}`} title="Remove" onClick={() => setTabs((list) => list.filter((item) => item.id !== tab.id))}><X size={15} /></button>
                                          )}
                                        </span>
                                      )}
                                    </div>
                                    {!locked && (
                                      <div className="td-tab-opts">
                                        <span className="td-tab-opt"><small>Place</small>
                                          <Segmented label={`Where ${block.label} shows`} value={tab.place}
                                            options={[{ value: "tab", label: "Own tab" }, { value: "overview", label: "In Overview" }]} onChange={(place) => editTab(tab.id, { place: place as PopupTab["place"] })} />
                                        </span>
                                      </div>
                                    )}
                                  </li>
                                );
                              })}
                            </ol>
                          </Group>
                          {addable.length > 0 && (
                            <Group title="Add a block for everyone" note="It opens inside the Overview; move it to its own tab any time">
                              <div className="td-addblocks">
                                {addable.map((id) => (
                                  <button key={id} type="button" className="td-addblock" title={vocab.blocks[id].desc} onClick={() => setTabs((list) => [...list, { id, place: "overview", hidden: false }])}>
                                    <Plus size={13} aria-hidden /><span aria-hidden>{vocab.blocks[id].icon}</span>{vocab.blocks[id].label}
                                  </button>
                                ))}
                              </div>
                            </Group>
                          )}
                          {draft.tabs && <button type="button" className="td-link" onClick={() => set({ tabs: undefined })}><RotateCcw size={13} aria-hidden />Back to the standard tabs</button>}
                        </>
                      )}
                      {section === "overview" && (
                        <>
                          <Group title="Parts of the Overview">
                            {vocab.parts.map((part) => (
                              <Row key={part.value} label={part.label} hint={part.hint}>
                                <Toggle label={part.label} checked={draft.sections?.[part.value] !== false} onChange={(on) => set((d) => ({ sections: { ...d.sections, [part.value]: on } }))} />
                              </Row>
                            ))}
                          </Group>
                          <Group title="Details shown" note="A hidden detail keeps its value; it just isn't shown">
                            <div className="td-chips">
                              {vocab.fields.map((field) => {
                                const on = draft.fields?.[field.value] !== false;
                                return (
                                  <button key={field.value} type="button" className="td-chip" aria-pressed={on} onClick={() => set((d) => ({ fields: { ...d.fields, [field.value]: d.fields?.[field.value] === false } }))}>
                                    {on ? <Check size={13} aria-hidden /> : <Plus size={13} aria-hidden />}{field.label}
                                  </button>
                                );
                              })}
                            </div>
                          </Group>
                        </>
                      )}
                    </>
                  )}
                </div>

                <aside className="td-preview-pane" aria-label="Preview">
                  <div className="td-preview-head" style={{ flexWrap: "nowrap" }}>
                    <div className="min-w-0" style={{ flex: "1 1 0", minWidth: 0 }}>
                      {/* Hold to compare sits beside the title and always keeps its space, so the Page / Board / Sheet switch never moves when a setting changes. */}
                      <div className="td-row-label" style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 32 }}>
                        Preview
                        <button type="button" className="td-compare" aria-pressed={comparing} title={`Hold to see ${subject} as it is now`}
                          disabled={!dirty} aria-hidden={!dirty} tabIndex={dirty ? 0 : -1} style={dirty ? undefined : { visibility: "hidden" }}
                          onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); compare(true); }} onPointerUp={() => compare(false)} onPointerCancel={() => compare(false)} onLostPointerCapture={() => compare(false)}
                          onKeyDown={(event) => { if ((event.key === " " || event.key === "Enter") && !event.repeat) { event.preventDefault(); compare(true); } }}
                          onKeyUp={(event) => { if (event.key === " " || event.key === "Enter") compare(false); }} onBlur={() => comparing && compare(false)}>
                          <Eye size={14} aria-hidden />Hold to compare
                        </button>
                      </div>
                      <div className="td-row-hint" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={comparing ? `Showing ${subject} as it is now. Let go to see your changes again` : undefined}>{comparing ? `Showing ${subject} as it is now. Let go to see your changes again` : "Real checks from this template, with your changes"}</div>
                    </div>
                    <div className="td-preview-tools" style={{ flex: "none" }}>
                      <Segmented label="Preview" value={mode} options={[{ value: "page", label: "Page" }, { value: "board", label: "Board" }, { value: "sheet", label: "Sheet" }]} onChange={(value) => setMode(value as Mode)} />
                    </div>
                  </div>
                  <div inert className="td-preview">
                    {mode === "page" ? pagePreview : preview(mode)}
                    {POPUP_SECTIONS.includes(section) && step !== "review" && <PopupMock design={draft} named />}
                  </div>
                </aside>
              </div>
            </div>
          </div>
        </div>
      </div>
    </WorkPopup>
  );
}
