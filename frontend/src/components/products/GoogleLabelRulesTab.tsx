import ColorableTable from "../table/ColorableTable";
import { ColumnHeaderPill } from "../table/ColumnMoveGrip";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Copy, GripVertical, Package, Pencil, Plus, RotateCcw, Search, Send, Tags, Trash2, X } from "lucide-react";
import ResizablePopup from "../ui/ResizablePopup";
import { ToggleSwitch } from "../ui/ToggleSwitch";
import { ProductHeaderTooltip } from "./ProductHeaderTooltip";
import { api, request } from "../../lib/api";
import { GOOGLE_LABEL_KEY_OPTIONS, STORE_LABELS } from "../../pages/products/constants";
import type { GoogleLabelKey } from "../../pages/products/types";
import type { Product } from "../../types";

/* ── Google Label Rules ────────────────────────────────────────
 * Stage rules for a Google Shopping custom label column: a product carrying the
 * stage's filter tag gets the stage's label value, but only when its current
 * label is one of the allowed values. Stages run top to bottom, so a later stage
 * lists the earlier stages' values as replaceable and wins over them.
 *
 * Stored in the team-shared `/api/shared-labels` store rather than per-user
 * preferences: a rule one person edits is the rule everyone's labels follow.
 */

const RULES_KEY = "products.google_label_rules";
function ruleHeader(label: string, description: string) {
  return <ProductHeaderTooltip label={label} description={description}><ColumnHeaderPill><span tabIndex={0}>{label}</span></ColumnHeaderPill></ProductHeaderTooltip>;
}
/** Stands for "the product has no value in this label yet". */
export const BLANK_VALUE = "__blank__";

export type LabelStage = {
  id: string;
  name: string;
  filterTag: string;
  labelValue: string;
  allowed: string[];
  enabled: boolean;
};
export type GoogleLabelRules = Partial<Record<GoogleLabelKey, LabelStage[]>>;

type SaveState = "idle" | "saving" | "saved" | "error";

const newId = () => `stage_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const emptyStage = (): LabelStage => ({ id: newId(), name: "", filterTag: "", labelValue: "", allowed: [BLANK_VALUE], enabled: true });
const valueText = (v: string) => (v === BLANK_VALUE ? "Blank" : v);

function coerceRules(value: unknown): GoogleLabelRules {
  if (!value || typeof value !== "object") return {};
  const out: GoogleLabelRules = {};
  for (const { key } of GOOGLE_LABEL_KEY_OPTIONS) {
    const list = (value as Record<string, unknown>)[key];
    if (!Array.isArray(list)) continue;
    out[key] = list
      .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === "object")
      .map(s => ({
        id: typeof s.id === "string" && s.id ? s.id : newId(),
        name: String(s.name ?? ""),
        filterTag: String(s.filterTag ?? ""),
        labelValue: String(s.labelValue ?? ""),
        allowed: Array.isArray(s.allowed) ? s.allowed.map(String).filter(Boolean) : [],
        enabled: s.enabled !== false,
      }));
  }
  return out;
}

/* The Formal ladder already in use on Custom Label 0. Each stage may replace
   the values of the stages above it, so a product climbs Top → Best → Pin →
   Feature as it picks up tags, and never drops back down. */
const formalStage = (id: string, name: string, tag: string, value: string, allowed: string[]): LabelStage =>
  ({ id, name, filterTag: tag, labelValue: value, allowed: [BLANK_VALUE, ...allowed], enabled: true });
export const DEFAULT_RULES: GoogleLabelRules = {
  custom_label_0: [
    formalStage("stage_formal_top", "Top Formal", "TopFormal", "TopFormal", []),
    formalStage("stage_formal_best", "Best Formal", "BestFormal", "BestFormal", ["TopFormal"]),
    formalStage("stage_formal_pin", "Pin Formal", "PinFormal", "PinFormal", ["TopFormal", "BestFormal"]),
    formalStage("stage_formal_feature", "Feature Formal", "FeatureFormal", "FeatureFormal", ["TopFormal", "BestFormal", "PinFormal"]),
  ],
};

const PILL = "inline-flex items-center rounded-md border border-dark-border bg-dark-bg3 px-2 py-0.5 text-[11px] font-medium text-dark-text2";
const ICON_BTN = "inline-flex h-7 w-7 items-center justify-center rounded-md text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text disabled:cursor-not-allowed disabled:opacity-40";

export default function GoogleLabelRulesTab({ canEdit, canPush }: {
  canEdit: boolean;
  /** Pushing labels writes to Shopify, gated separately from editing the rules. */
  canPush: boolean;
}) {
  const [rules, setRules] = useState<GoogleLabelRules>({});
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [labelKey, setLabelKey] = useState<GoogleLabelKey>("custom_label_0");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState("");
  const [editing, setEditing] = useState<{ stage: LabelStage; isNew: boolean } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [tagOptions, setTagOptions] = useState<string[]>([]);
  const [labelOptions, setLabelOptions] = useState<string[]>([]);
  const [pushOpen, setPushOpen] = useState(false);
  // Stage rows ticked for pushing. Only these stages run against Shopify and data.db.
  const [selectedStageIds, setSelectedStageIds] = useState<Set<string>>(new Set());
  const saveSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    request<{ value: unknown }>(`/shared-labels/${RULES_KEY}`, { cache: "no-store" })
      // Nothing saved yet means nobody has set rules up: start from the Formal
      // ladder and save it, because the server-side push reads the saved rules.
      .then(body => {
        if (cancelled) return;
        if (body?.value != null) { setRules(coerceRules(body.value)); return; }
        setRules(DEFAULT_RULES);
        if (canEdit) request(`/shared-labels/${RULES_KEY}`, { method: "PUT", body: JSON.stringify({ value: DEFAULT_RULES }) }).catch(() => {});
      })
      .catch(e => { if (!cancelled) setLoadError(e?.message || "Could not load rules"); })
      .finally(() => { if (!cancelled) setLoaded(true); });
    // Suggestions only; the form still accepts any typed value.
    api.getTags().then(list => { if (!cancelled) setTagOptions(list.map(t => t.tag).filter(Boolean)); }).catch(() => {});
    api.getGoogleLabels().then(list => { if (!cancelled) setLabelOptions(list.map(l => l.label).filter(Boolean)); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const stages = useMemo(() => rules[labelKey] ?? [], [rules, labelKey]);
  const isPushable = (s: LabelStage) => s.enabled && Boolean(s.filterTag.trim()) && Boolean(s.labelValue.trim());
  // The ticked stages in table order, since stages run top to bottom. A stable
  // list so the push popup does not reload on every render.
  const pushStages = useMemo(
    () => stages.filter(s => selectedStageIds.has(s.id) && s.enabled && s.filterTag.trim() && s.labelValue.trim()),
    [stages, selectedStageIds],
  );
  const pushableStages = stages.filter(isPushable);
  const allStagesSelected = pushableStages.length > 0 && pushableStages.every(s => selectedStageIds.has(s.id));
  const toggleStageSelected = (id: string) => setSelectedStageIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAllStagesSelected = () =>
    setSelectedStageIds(allStagesSelected ? new Set() : new Set(pushableStages.map(s => s.id)));
  const labelName = GOOGLE_LABEL_KEY_OPTIONS.find(o => o.key === labelKey)?.label ?? labelKey;

  /** Every change is saved straight away, so a closed tab never loses a rule. */
  const commit = useCallback((nextStages: LabelStage[]) => {
    const next = { ...rules, [labelKey]: nextStages };
    const prev = rules;
    setRules(next);
    const seq = ++saveSeq.current;
    setSaveState("saving");
    setSaveError("");
    request(`/shared-labels/${RULES_KEY}`, { method: "PUT", body: JSON.stringify({ value: next }) })
      .then(() => { if (seq === saveSeq.current) setSaveState("saved"); })
      .catch(e => {
        if (seq !== saveSeq.current) return;
        setRules(prev);
        setSaveState("error");
        setSaveError(e?.message || "Save failed");
      });
  }, [rules, labelKey]);

  const saveStage = (stage: LabelStage) => {
    const exists = stages.some(s => s.id === stage.id);
    commit(exists ? stages.map(s => (s.id === stage.id ? stage : s)) : [...stages, stage]);
    setEditing(null);
  };
  const duplicateStage = (stage: LabelStage) => {
    const idx = stages.findIndex(s => s.id === stage.id);
    const copy = { ...stage, id: newId(), name: `${stage.name} (copy)`, allowed: [...stage.allowed] };
    commit([...stages.slice(0, idx + 1), copy, ...stages.slice(idx + 1)]);
  };
  const deleteStage = (id: string) => {
    commit(stages.filter(s => s.id !== id));
    setConfirmDeleteId(null);
  };
  const toggleStage = (id: string) => commit(stages.map(s => (s.id === id ? { ...s, enabled: !s.enabled } : s)));
  const moveStage = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const from = stages.findIndex(s => s.id === fromId);
    const to = stages.findIndex(s => s.id === toId);
    if (from < 0 || to < 0) return;
    const next = [...stages];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    commit(next);
  };

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-dark-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-dark-text">
            Stage Rules <span className="font-semibold text-dark-text3">({labelName})</span>
          </h2>
          <p className="mt-0.5 text-[11px] text-dark-text3">
            Define the tag, label value and allowed current values for each stage. Stages run top to bottom; drag to reorder.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SaveIndicator state={saveState} error={saveError} />
          <div className="flex items-center gap-0.5 rounded-lg border border-dark-border bg-dark-bg3 p-0.5 text-xs" role="tablist" aria-label="Google label column">
            {GOOGLE_LABEL_KEY_OPTIONS.map(opt => (
              <button
                key={opt.key}
                type="button"
                role="tab"
                aria-selected={labelKey === opt.key}
                onClick={() => { setLabelKey(opt.key); setConfirmDeleteId(null); setSelectedStageIds(new Set()); }}
                className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${labelKey === opt.key ? "bg-indigo-500/15 text-indigo-200" : "text-dark-text3 hover:text-dark-text2"}`}
                title={opt.label}
              >
                {opt.label.replace("Custom Label ", "Label ")}
              </button>
            ))}
          </div>
          {canPush && (
            <button
              type="button"
              className="btn-secondary inline-flex items-center gap-1.5"
              onClick={() => setPushOpen(true)}
              disabled={!loaded || saveState === "saving" || pushStages.length === 0}
              title={pushStages.length ? "Push the ticked stage rules to Shopify and the dashboard" : "Tick the stage rows to push"}
            >
              <Send size={12} />
              Push Selected ({pushStages.length})
            </button>
          )}
          {canEdit && (
            <button type="button" className="btn-primary inline-flex items-center gap-1.5" onClick={() => setEditing({ stage: emptyStage(), isNew: true })} disabled={!loaded}>
              <Plus size={12} />
              Add Stage
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div role="alert" className="flex items-center gap-2 border-b border-red-500/30 bg-red-500/5 px-4 py-2 text-[11px] text-red-300">
          <AlertTriangle size={12} /> {loadError}
        </div>
      )}

      <div className="overflow-x-auto">
        <ColorableTable id="GoogleLabelRulesTab-1"><table className="w-full min-w-[900px] text-xs">
          <thead className="bg-dark-bg2">
            <tr className="border-b-2 border-dark-border text-left text-[10px] uppercase tracking-wide text-dark-text3">
              {canPush && (
                <th className="w-[36px] py-2.5 pl-4 pr-1">
                  <ProductHeaderTooltip label="Select stages" description="Select enabled stages to include in a label push."><input type="checkbox" checked={allStagesSelected} onChange={toggleAllStagesSelected} disabled={pushableStages.length === 0} aria-label="Select all stages" className="h-3.5 w-3.5 accent-indigo-500" /></ProductHeaderTooltip>
                </th>
              )}
              <th className="w-[90px] px-2 py-2.5 font-semibold">{ruleHeader("Order", "The order in which labeling stages run, from top to bottom.")}</th>
              <th className="px-2 py-2.5 font-semibold">{ruleHeader("Stage Name", "A name that identifies this labeling stage.")}</th>
              <th className="px-2 py-2.5 font-semibold">{ruleHeader("Filter Tag", "Products with this tag are matched by this stage.")}<div className="font-medium normal-case tracking-normal text-dark-text3/80">Products with this tag</div></th>
              <th className="px-2 py-2.5 font-semibold">{ruleHeader("Assign Label Value", `The value saved to ${labelName} when this stage matches.`)}<div className="font-medium normal-case tracking-normal text-dark-text3/80">Saved to {labelName}</div></th>
              <th className="px-2 py-2.5 font-semibold">{ruleHeader("Allowed Current Values", "Only products with one of these current label values can be updated by this stage. Blank means no value is saved yet.")}<div className="font-medium normal-case tracking-normal text-dark-text3/80">Which will be replaced</div></th>
              <th className="w-[80px] px-2 py-2.5 text-center font-semibold">{ruleHeader("Status", "Enables or disables this stage when labeling rules are applied.")}</th>
              {canEdit && <th className="w-[120px] px-2 py-2.5 text-center font-semibold">{ruleHeader("Actions", "Edit, duplicate, or delete this stage.")}</th>}
            </tr>
          </thead>
          <tbody>
            {!loaded && (
              <tr><td colSpan={8} className="px-4 py-10 text-center text-dark-text3">Loading rules…</td></tr>
            )}
            {loaded && stages.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-dark-text3">
                  No stages for {labelName} yet.{canEdit && " Use Add Stage to create the first rule."}
                </td>
              </tr>
            )}
            {stages.map((stage, i) => (
              <tr
                key={stage.id}
                draggable={canEdit}
                onDragStart={e => { setDragId(stage.id); e.dataTransfer.effectAllowed = "move"; }}
                onDragOver={e => { if (dragId) e.preventDefault(); }}
                onDrop={e => { e.preventDefault(); if (dragId) moveStage(dragId, stage.id); setDragId(null); }}
                onDragEnd={() => setDragId(null)}
                className={`border-b border-dark-border/50 align-middle transition-colors last:border-b-0 hover:bg-dark-bg3/50 ${dragId === stage.id ? "opacity-40" : ""} ${stage.enabled ? "" : "opacity-60"} h-10`}
              >
                {canPush && (
                  <td className="py-2 pl-4 pr-1">
                    <input
                      type="checkbox"
                      checked={selectedStageIds.has(stage.id)}
                      onChange={() => toggleStageSelected(stage.id)}
                      disabled={!isPushable(stage)}
                      title={isPushable(stage) ? undefined : "Enable this stage to push it"}
                      aria-label={`Select ${stage.name || `stage ${i + 1}`} for push`}
                      className="h-3.5 w-3.5 accent-indigo-500"
                    />
                  </td>
                )}
                <td className="px-2 py-2">
                  <div className="flex items-center gap-1.5">
                    {canEdit && <GripVertical size={13} className="cursor-grab text-dark-text3" aria-hidden />}
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-indigo-500/15 text-[11px] font-bold text-indigo-200">{i + 1}</span>
                  </div>
                </td>
                <td className="px-2 py-2 font-semibold text-dark-text">{stage.name || "—"}</td>
                <td className="px-2 py-2"><span className={PILL}>{stage.filterTag || "—"}</span></td>
                <td className="px-2 py-2"><span className={`${PILL} border-emerald-500/30 bg-emerald-500/10 text-emerald-300`}>{stage.labelValue || "—"}</span></td>
                <td className="px-2 py-2">
                  <div className="flex flex-wrap gap-1">
                    {stage.allowed.length === 0 ? <span className="text-dark-text3">—</span> : stage.allowed.map(v => (
                      <span key={v} className={PILL}>{valueText(v)}{v === BLANK_VALUE && stage.allowed.length === 1 ? " only" : ""}</span>
                    ))}
                  </div>
                </td>
                <td className="px-2 py-2">
                  <div className="flex justify-center">
                    <ToggleSwitch checked={stage.enabled} onChange={() => toggleStage(stage.id)} disabled={!canEdit} tone="emerald" label={`${stage.enabled ? "Disable" : "Enable"} ${stage.name}`} />
                  </div>
                </td>
                {canEdit && (
                  <td className="px-2 py-2">
                    {confirmDeleteId === stage.id ? (
                      <div className="flex items-center justify-center gap-1">
                        <button type="button" onClick={() => deleteStage(stage.id)} className="rounded-md bg-red-500/15 px-2 py-1 text-[11px] font-semibold text-red-300 hover:bg-red-500/25">Delete</button>
                        <button type="button" onClick={() => setConfirmDeleteId(null)} className={ICON_BTN} aria-label="Cancel delete"><X size={13} /></button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-center gap-0.5">
                        <button type="button" onClick={() => setEditing({ stage: { ...stage, allowed: [...stage.allowed] }, isNew: false })} className={`${ICON_BTN} hover:text-indigo-300`} title="Edit stage" aria-label={`Edit ${stage.name}`}><Pencil size={13} /></button>
                        <button type="button" onClick={() => duplicateStage(stage)} className={ICON_BTN} title="Duplicate stage" aria-label={`Duplicate ${stage.name}`}><Copy size={13} /></button>
                        <button type="button" onClick={() => setConfirmDeleteId(stage.id)} className={`${ICON_BTN} hover:text-red-300`} title="Delete stage" aria-label={`Delete ${stage.name}`}><Trash2 size={13} /></button>
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table></ColorableTable>
      </div>

      {editing && (
        <StageEditor
          initial={editing.stage}
          isNew={editing.isNew}
          labelName={labelName}
          otherStages={stages.filter(s => s.id !== editing.stage.id)}
          tagOptions={tagOptions}
          labelOptions={labelOptions}
          onCancel={() => setEditing(null)}
          onSave={saveStage}
        />
      )}

      {pushOpen && (
        <PushLabelsPopup
          labelKey={labelKey}
          labelName={labelName}
          stages={pushStages}
          onClose={() => setPushOpen(false)}
        />
      )}
    </div>
  );
}

function SaveIndicator({ state, error }: { state: SaveState; error: string }) {
  if (state === "idle") return null;
  if (state === "saving") return <span className="text-[11px] text-dark-text3" aria-live="polite">Saving…</span>;
  if (state === "saved") return <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300" aria-live="polite"><CheckCircle2 size={12} /> Saved</span>;
  return <span className="inline-flex items-center gap-1 text-[11px] text-red-300" role="alert" title={error}><AlertTriangle size={12} /> Not saved: {error}</span>;
}

function StageEditor({ initial, isNew, labelName, otherStages, tagOptions, labelOptions, onCancel, onSave }: {
  initial: LabelStage;
  isNew: boolean;
  labelName: string;
  otherStages: LabelStage[];
  tagOptions: string[];
  labelOptions: string[];
  onCancel: () => void;
  onSave: (stage: LabelStage) => void;
}) {
  const [draft, setDraft] = useState<LabelStage>(initial);
  const [allowedInput, setAllowedInput] = useState("");
  const [touched, setTouched] = useState(false);
  const set = <K extends keyof LabelStage>(key: K, value: LabelStage[K]) => setDraft(d => ({ ...d, [key]: value }));

  const addAllowed = (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    const normalized = value.toLowerCase() === "blank" ? BLANK_VALUE : value;
    setDraft(d => (d.allowed.includes(normalized) ? d : { ...d, allowed: [...d.allowed, normalized] }));
    setAllowedInput("");
  };
  const removeAllowed = (value: string) => setDraft(d => ({ ...d, allowed: d.allowed.filter(v => v !== value) }));

  // Quick picks: Blank plus the values the other stages assign, which is what a
  // later stage usually needs to be allowed to replace.
  const quickPicks = useMemo(() => {
    const seen = new Set<string>();
    return [BLANK_VALUE, ...otherStages.map(s => s.labelValue.trim())]
      .filter(v => v && !seen.has(v) && (seen.add(v), true))
      .filter(v => !draft.allowed.includes(v));
  }, [otherStages, draft.allowed]);

  const errors = {
    name: !draft.name.trim() ? "Stage name is required" : "",
    filterTag: !draft.filterTag.trim() ? "Filter tag is required" : "",
    labelValue: !draft.labelValue.trim() ? "Label value is required" : "",
    allowed: draft.allowed.length === 0 ? "Add at least one allowed current value" : "",
  };
  const valid = !Object.values(errors).some(Boolean);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!valid) return;
    onSave({ ...draft, name: draft.name.trim(), filterTag: draft.filterTag.trim(), labelValue: draft.labelValue.trim() });
  };

  const fieldClass = (err: string) => `input-field h-9 w-full ${touched && err ? "border-red-500/60" : ""}`;
  const FieldError = ({ msg }: { msg: string }) => (touched && msg ? <p className="mt-1 text-[11px] text-red-300">{msg}</p> : null);

  return (
    <ResizablePopup
      icon={Tags}
      ariaLabel={isNew ? "Add stage" : `Edit stage ${initial.name}`}
      title={isNew ? "Add Stage" : "Edit Stage"}
      subtitle={`Rule for ${labelName}`}
      onClose={onCancel}
      widthRatio={0.42}
      heightRatio={0.78}
    >
      <form onSubmit={submit} className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <div>
            <label htmlFor="gl-stage-name" className="mb-1 block text-xs font-semibold text-dark-text2">Stage Name <span className="text-red-400">*</span></label>
            <input id="gl-stage-name" autoFocus value={draft.name} onChange={e => set("name", e.target.value)} placeholder="e.g. Feature Formal" className={fieldClass(errors.name)} />
            <FieldError msg={errors.name} />
          </div>
          <div>
            <label htmlFor="gl-stage-tag" className="mb-1 block text-xs font-semibold text-dark-text2">Filter Tag <span className="text-red-400">*</span></label>
            <input id="gl-stage-tag" list="gl-stage-tag-options" value={draft.filterTag} onChange={e => set("filterTag", e.target.value)} placeholder="Products with this tag" className={fieldClass(errors.filterTag)} />
            <datalist id="gl-stage-tag-options">{tagOptions.map(t => <option key={t} value={t} />)}</datalist>
            <FieldError msg={errors.filterTag} />
          </div>
          <div>
            <label htmlFor="gl-stage-value" className="mb-1 block text-xs font-semibold text-dark-text2">Assign Label Value <span className="text-red-400">*</span></label>
            <input id="gl-stage-value" list="gl-stage-value-options" value={draft.labelValue} onChange={e => set("labelValue", e.target.value)} placeholder={`Value saved to ${labelName}`} className={fieldClass(errors.labelValue)} />
            <datalist id="gl-stage-value-options">{labelOptions.map(l => <option key={l} value={l} />)}</datalist>
            <FieldError msg={errors.labelValue} />
          </div>
          <div>
            <label htmlFor="gl-stage-allowed" className="mb-1 block text-xs font-semibold text-dark-text2">Allowed Current Values <span className="text-red-400">*</span></label>
            <div className={`rounded-md border bg-dark-bg3 p-2 ${touched && errors.allowed ? "border-red-500/60" : "border-dark-border"}`}>
              <div className="flex flex-wrap gap-1.5">
                {draft.allowed.map(v => (
                  <span key={v} className="inline-flex items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 py-0.5 pl-2 pr-1 text-[11px] font-medium text-dark-text">
                    {valueText(v)}
                    <button type="button" onClick={() => removeAllowed(v)} className="rounded p-0.5 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" aria-label={`Remove ${valueText(v)}`}><X size={11} /></button>
                  </span>
                ))}
                <input
                  id="gl-stage-allowed"
                  list="gl-stage-value-options"
                  value={allowedInput}
                  onChange={e => setAllowedInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addAllowed(allowedInput); }
                    else if (e.key === "Backspace" && !allowedInput && draft.allowed.length) removeAllowed(draft.allowed[draft.allowed.length - 1]);
                  }}
                  onBlur={() => addAllowed(allowedInput)}
                  placeholder={draft.allowed.length ? "Add value…" : "Type a value and press Enter"}
                  className="min-w-[140px] flex-1 bg-transparent px-1 py-0.5 text-xs text-dark-text outline-none placeholder:text-dark-text3"
                />
              </div>
            </div>
            {quickPicks.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Quick add</span>
                {quickPicks.map(v => (
                  <button key={v} type="button" onClick={() => addAllowed(v === BLANK_VALUE ? "blank" : v)} className="inline-flex items-center gap-1 rounded-md border border-dashed border-dark-border px-2 py-0.5 text-[11px] text-dark-text2 hover:border-indigo-500/50 hover:text-indigo-200">
                    <Plus size={10} /> {valueText(v)}
                  </button>
                ))}
              </div>
            )}
            <FieldError msg={errors.allowed} />
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold text-dark-text2">Status</span>
            <ToggleSwitch checked={draft.enabled} onChange={() => set("enabled", !draft.enabled)} tone="emerald" label="Stage enabled" />
            <span className="text-xs text-dark-text3">{draft.enabled ? "Enabled" : "Disabled"}</span>
          </div>

          <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-3 text-[11px] leading-relaxed text-dark-text2">
            <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-indigo-300">Rule formula</div>
            If a product has tag <b className="text-dark-text">{draft.filterTag.trim() || "…"}</b> and its {labelName} is{" "}
            <b className="text-dark-text">{draft.allowed.length ? draft.allowed.map(valueText).join(" / ") : "…"}</b>
            <ArrowRight size={11} className="mx-1 inline align-[-1px]" />
            set {labelName} to <b className="text-emerald-300">{draft.labelValue.trim() || "…"}</b>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-dark-border px-5 py-3">
          <button type="button" onClick={onCancel} className="btn-secondary">Cancel</button>
          <button type="submit" className="btn-primary" disabled={touched && !valid}>{isNew ? "Add Stage" : "Save Stage"}</button>
        </div>
      </form>
    </ResizablePopup>
  );
}

/* ── Push Labels ───────────────────────────────────────────────
 * Manual sync: the user ticks products and only those are touched. The server
 * reads each store's live Shopify label, runs the enabled stages top to bottom
 * and pushes only where the value changes, then mirrors the result to data.db
 * (routes/products/google_label_rules.py). Sent in small batches so progress
 * shows as it goes and one slow store cannot time the whole run out.
 */

type SyncStoreOutcome = { store: string; status: "updated" | "already_correct" | "not_allowed" | "failed"; from: string; to: string; stage: string; message: string };
type SyncResult = { style_number: string; status: "updated" | "skipped" | "failed"; reason: string; label: string | null; stores: SyncStoreOutcome[]; db_error?: string };
type SyncResponse = { results: SyncResult[] };

const SYNC_BATCH = 10;
const PUSH_PAGE_SIZE = 50;
const PUSH_STORES = ["tdo", "wdo", "kos", "im"] as const;
const SYNC_STATUS_TONE: Record<SyncResult["status"], string> = {
  updated: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  skipped: "border-dark-border bg-dark-bg3 text-dark-text3",
  failed: "border-red-500/30 bg-red-500/10 text-red-300",
};

const rowTags = (p: Product) =>
  String(p.current_target_tags ?? "").split(",").map(t => t.trim()).filter(Boolean);
const dashboardLabel = (p: Product, key: GoogleLabelKey) =>
  String((p as unknown as Record<string, unknown>)[key.replace("custom_label_", "google_shopping_label_")] ?? "").trim();

function PushLabelsPopup({ labelKey, labelName, stages, onClose }: {
  labelKey: GoogleLabelKey;
  labelName: string;
  stages: LabelStage[];
  onClose: () => void;
}) {
  const [products, setProducts] = useState<Product[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [stores, setStores] = useState<Record<string, boolean>>({ tdo: true, wdo: true, kos: true, im: true });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Record<string, SyncResult>>({});
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null);

  const stageTags = useMemo(() => new Set(stages.map(s => s.filterTag.trim().toLowerCase())), [stages]);

  useEffect(() => {
    let cancelled = false;
    // The product list matches tags exactly, capitals included, but a stage tag
    // typed "Topformal" means the catalog's "TopFormal" (the rules themselves
    // match without regard to capitals). Resolve each stage tag to the real
    // spellings from the tag list, then query those.
    api.getTags()
      .catch(() => [] as { tag: string; count: number }[])
      .then(allTags => {
        const wanted = new Set(stages.map(s => s.filterTag.trim().toLowerCase()));
        const tags = new Set(stages.map(s => s.filterTag.trim()));
        allTags.forEach(t => { if (wanted.has(t.tag.trim().toLowerCase())) tags.add(t.tag.trim()); });
        return Promise.all([...tags].map(tag => api.getProducts({ tag, page: "1", per_page: "100000" }) as Promise<{ products?: Product[] }>));
      })
      .then(pages => {
        if (cancelled) return;
        const byStyle = new Map<string, Product>();
        pages.forEach(res => (res.products || []).forEach(p => byStyle.set(p.style_number, p)));
        setProducts([...byStyle.values()].sort((a, b) => a.style_number.localeCompare(b.style_number, undefined, { numeric: true })));
      })
      .catch(e => { if (!cancelled) setLoadError(e?.message || "Could not load products"); });
    return () => { cancelled = true; };
  }, [stages]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products || []).filter(p =>
      !q || p.style_number.toLowerCase().includes(q) || String(p.vendor || "").toLowerCase().includes(q) || rowTags(p).some(t => t.toLowerCase().includes(q)),
    );
  }, [products, search]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PUSH_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filtered.slice((currentPage - 1) * PUSH_PAGE_SIZE, currentPage * PUSH_PAGE_SIZE);
  const pageAllSelected = pageRows.length > 0 && pageRows.every(p => selected.has(p.style_number));

  const counts = useMemo(() => {
    const c = { updated: 0, skipped: 0, failed: 0 };
    Object.values(results).forEach(r => { c[r.status] += 1; });
    return c;
  }, [results]);
  const failedStyles = Object.values(results).filter(r => r.status === "failed").map(r => r.style_number);
  const chosenStores = PUSH_STORES.filter(s => stores[s]);

  const toggleRow = (style: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(style)) next.delete(style); else next.add(style);
    return next;
  });
  const togglePage = () => setSelected(prev => {
    const next = new Set(prev);
    pageRows.forEach(p => (pageAllSelected ? next.delete(p.style_number) : next.add(p.style_number)));
    return next;
  });
  // Every product matching the stage tags (and the search, if any), across all pages.
  const allMatchingSelected = filtered.length > 0 && filtered.every(p => selected.has(p.style_number));
  const selectAllMatching = () => setSelected(prev => {
    const next = new Set(prev);
    filtered.forEach(p => next.add(p.style_number));
    return next;
  });

  const logSync = (r: SyncResult, product: Product | undefined) => {
    if (!product || r.status === "skipped" || !r.stores.length) return;
    const first = r.stores.find(o => o.status !== "failed") ?? r.stores[0];
    void api.logPushHistoryEntry({
      style_number: r.style_number,
      admin_link: product.wdo_admin_link || product.tdo_admin_link || product.im_admin_link || product.kos_admin_link || "",
      action_type: "Google Label",
      status: r.status === "failed" ? "failed" : "done",
      store: r.stores.map(o => o.store).join(","),
      result_message: r.status === "failed" ? r.reason : `Google Label Rules: ${first.from || "(blank)"} → ${first.to}`,
      sync_fields: { google_label: `__google_label_change__:${labelKey}:${JSON.stringify({ from: first.from, to: first.to })}` },
      store_results: r.stores.map(o => ({
        store: o.store,
        status: o.status === "failed" ? "failed" : "synced",
        fields: ["google_label"],
        ...(o.message ? { message: o.message } : {}),
      })),
    }).catch(() => {});
  };

  const sync = async (styles: string[]) => {
    if (!styles.length || !chosenStores.length || running) return;
    const bySty = new Map((products || []).map(p => [p.style_number, p]));
    setRunning({ done: 0, total: styles.length });
    // Clear earlier outcomes for the styles being retried so counts stay honest.
    setResults(prev => { const next = { ...prev }; styles.forEach(s => delete next[s]); return next; });
    for (let i = 0; i < styles.length; i += SYNC_BATCH) {
      const batch = styles.slice(i, i + SYNC_BATCH);
      let batchResults: SyncResult[];
      try {
        const res = await request<SyncResponse>("/products/google-label-rules/sync", {
          method: "POST",
          body: JSON.stringify({ key: labelKey, style_numbers: batch, stores: chosenStores, stage_ids: stages.map(s => s.id) }),
          timeoutMs: 600000,
        });
        batchResults = res.results;
      } catch (e: any) {
        const reason = e?.message || "Sync request failed";
        batchResults = batch.map(style => ({ style_number: style, status: "failed", reason, label: null, stores: [] }));
      }
      setResults(prev => {
        const next = { ...prev };
        batchResults.forEach(r => { next[r.style_number] = r; });
        return next;
      });
      batchResults.forEach(r => logSync(r, bySty.get(r.style_number)));
      // Mirror the synced value into the list so the Dashboard column is current.
      const field = labelKey.replace("custom_label_", "google_shopping_label_");
      setProducts(prev => prev && prev.map(p => {
        const r = batchResults.find(x => x.style_number === p.style_number);
        return r && r.label !== null ? ({ ...p, [field]: r.label } as Product) : p;
      }));
      setRunning({ done: Math.min(i + batch.length, styles.length), total: styles.length });
    }
    setRunning(null);
  };

  return (
    <ResizablePopup
      icon={Send}
      ariaLabel={`Push ${labelName}`}
      title={`Push ${labelName}`}
      subtitle={`Runs ${stages.length} selected stage${stages.length === 1 ? "" : "s"} (${stages.map(s => s.name).join(" → ")}) on the selected products only. Live Shopify values are read before anything is pushed.`}
      onClose={() => { if (!running) onClose(); }}
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex flex-wrap items-center gap-3 border-b border-dark-border px-5 py-3">
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Stores</span>
            {PUSH_STORES.map(s => (
              <button
                key={s}
                type="button"
                disabled={Boolean(running)}
                onClick={() => setStores(prev => ({ ...prev, [s]: !prev[s] }))}
                aria-pressed={stores[s]}
                className={`h-7 rounded-md border px-2.5 text-[11px] font-bold uppercase transition-colors disabled:opacity-50 ${stores[s] ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-100" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text"}`}
              >
                {STORE_LABELS[s] || s}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
            <input value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Search style, vendor, tags…" aria-label="Search products" className="input-field h-8 w-[220px] pl-7" />
          </div>
          <div className="ml-auto flex items-center gap-2">
            {allMatchingSelected ? (
              <button type="button" onClick={() => setSelected(new Set())} disabled={Boolean(running)} className="btn-secondary">
                Clear Selection
              </button>
            ) : (
              <button type="button" onClick={selectAllMatching} disabled={!filtered.length || Boolean(running)} className="btn-secondary" title="Select every product that matches the stage tags, on all pages">
                Select All ({filtered.length})
              </button>
            )}
            {failedStyles.length > 0 && (
              <button type="button" onClick={() => void sync(failedStyles)} disabled={Boolean(running) || !chosenStores.length} className="btn-secondary inline-flex items-center gap-1.5">
                <RotateCcw size={12} /> Retry Failed ({failedStyles.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => void sync([...selected])}
              disabled={selected.size === 0 || Boolean(running) || !chosenStores.length}
              className="btn-primary inline-flex items-center gap-1.5"
              title={!chosenStores.length ? "Select at least one store" : undefined}
            >
              <Send size={12} />
              {running ? `Syncing ${running.done}/${running.total}…` : `Sync Selected (${selected.size})`}
            </button>
          </div>
        </div>

        {(running || Object.keys(results).length > 0) && (
          <div className="flex flex-wrap items-center gap-4 border-b border-dark-border px-5 py-2.5 text-xs" aria-live="polite">
            <span className="font-semibold text-emerald-300">{counts.updated} updated</span>
            <span className="font-semibold text-dark-text3">{counts.skipped} skipped</span>
            <span className="font-semibold text-red-300">{counts.failed} failed</span>
            {running && (
              <div className="h-1.5 min-w-[160px] flex-1 overflow-hidden rounded-full bg-dark-bg3">
                <div className="h-full bg-indigo-400 transition-all" style={{ width: `${(running.done / running.total) * 100}%` }} />
              </div>
            )}
          </div>
        )}

        {pageAllSelected && !allMatchingSelected && (
          <div className="flex flex-wrap items-center justify-center gap-2 border-b border-dark-border bg-indigo-500/5 px-5 py-2 text-xs text-dark-text2">
            <span>All {pageRows.length} products on this page are selected.</span>
            <button type="button" onClick={selectAllMatching} disabled={Boolean(running)} className="font-semibold text-indigo-300 hover:text-indigo-200">
              Select all {filtered.length} matching products
            </button>
          </div>
        )}
        {allMatchingSelected && filtered.length > pageRows.length && (
          <div className="flex flex-wrap items-center justify-center gap-2 border-b border-dark-border bg-indigo-500/5 px-5 py-2 text-xs text-dark-text2">
            <span>All {filtered.length} matching products are selected.</span>
            <button type="button" onClick={() => setSelected(new Set())} disabled={Boolean(running)} className="font-semibold text-indigo-300 hover:text-indigo-200">
              Clear selection
            </button>
          </div>
        )}

        {/* No top padding: rows scrolling up must disappear under the sticky
            header, not show through a gap above it. */}
        <div className="min-h-0 flex-1 overflow-auto px-5 pb-3">
          {loadError && <div role="alert" className="flex items-center gap-2 pt-3 text-xs text-red-300"><AlertTriangle size={12} /> {loadError}</div>}
          {!products && !loadError && <div className="py-10 text-center text-xs text-dark-text3">Loading products with the stage tags…</div>}
          {products && (
            <ColorableTable id="GoogleLabelRulesTab-2"><table className="w-full min-w-[820px] text-xs">
              <thead className="sticky top-0 z-20 bg-dark-bg2">
                <tr className="border-b-2 border-dark-border text-left text-[10px] uppercase tracking-wide text-dark-text3">
                  <th className="w-[36px] px-2 py-2.5">
                    <ProductHeaderTooltip label="Select products" description="Select products on this page to include in a label push."><input type="checkbox" checked={pageAllSelected} onChange={togglePage} disabled={!pageRows.length || Boolean(running)} aria-label="Select all on this page" className="h-3.5 w-3.5 accent-indigo-500" /></ProductHeaderTooltip>
                  </th>
                  <th className="w-[48px] px-2 py-2.5 font-semibold">{ruleHeader("Image", "The product's image.")}</th>
                  <th className="px-2 py-2.5 font-semibold">{ruleHeader("Style #", "The product's style number.")}</th>
                  <th className="px-2 py-2.5 font-semibold">{ruleHeader("Stage Tags", "Product tags that match the configured labeling stages.")}</th>
                  <th className="px-2 py-2.5 font-semibold">{ruleHeader(`${labelName} (dashboard)`, `The product's current ${labelName} value saved in the dashboard.`)}</th>
                  <th className="px-2 py-2.5 font-semibold">{ruleHeader("Sync Result", "The result of pushing this product's label, including store results and any reported issues.")}</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-dark-text3">No products carry this label's stage tags.</td></tr>
                )}
                {pageRows.map(p => {
                  const r = results[p.style_number];
                  const current = dashboardLabel(p, labelKey);
                  return (
                    <tr key={p.style_number} className="border-b border-dark-border/50 last:border-b-0 hover:bg-dark-bg3/50 h-[52px]">
                      <td className="px-2 py-2">
                        <input type="checkbox" checked={selected.has(p.style_number)} onChange={() => toggleRow(p.style_number)} disabled={Boolean(running)} aria-label={`Select ${p.style_number}`} className="h-3.5 w-3.5 accent-indigo-500" />
                      </td>
                      <td className="px-2 py-2">
                        {p.first_image_url
                          ? <img src={p.first_image_url} alt="" loading="lazy" className="h-10 w-8 rounded object-cover" />
                          : <div className="flex h-10 w-8 items-center justify-center rounded border border-dark-border bg-dark-bg3"><Package size={11} className="text-dark-text3" /></div>}
                      </td>
                      <td className="px-2 py-2">
                        <div className="font-bold text-dark-text">{p.style_number}</div>
                        <div className="text-[10px] text-dark-text3">{p.vendor || "—"}</div>
                      </td>
                      <td className="px-2 py-2">
                        <div className="flex flex-wrap gap-1">
                          {rowTags(p).filter(t => stageTags.has(t.toLowerCase())).map(t => <span key={t} className={PILL}>{t}</span>)}
                        </div>
                      </td>
                      <td className="px-2 py-2"><span className={PILL}>{current || "(Blank)"}</span></td>
                      <td className="px-2 py-2">
                        {r ? (
                          <div className="space-y-1">
                            <span className={`${PILL} ${SYNC_STATUS_TONE[r.status]} capitalize`}>{r.status}</span>
                            {r.reason && <div className="max-w-[340px] text-[10px] text-dark-text3">{r.reason}</div>}
                            {r.stores.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {r.stores.map(o => (
                                  <span key={o.store} className="text-[10px] text-dark-text3" title={o.message || undefined}>
                                    {STORE_LABELS[o.store] || o.store}: {o.status === "updated" ? `${o.from || "(Blank)"} → ${o.to}` : o.status.replace("_", " ")}
                                  </span>
                                ))}
                              </div>
                            )}
                            {r.db_error && <div className="text-[10px] text-amber-300">Shopify updated, data.db not saved: {r.db_error}</div>}
                          </div>
                        ) : <span className="text-dark-text3">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></ColorableTable>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-dark-border px-5 py-2.5 text-[11px] text-dark-text3">
          <span>{selected.size} selected · {filtered.length} products</span>
          <div className="flex items-center gap-2">
            <button type="button" className="tdo-pager-btn" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Prev</button>
            <span>Page {currentPage} of {pageCount}</span>
            <button type="button" className="tdo-pager-btn" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</button>
          </div>
        </div>
      </div>
    </ResizablePopup>
  );
}
