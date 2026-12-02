import { useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import { Modal } from "./Modal";
import { REGISTRY_BY_ID } from "./registry";
import type { PanelData, SettingField, WidgetInstance, WidgetSettings } from "./types";

/* Settings pop-up. The form is generated from the widget's `fields` schema, so
   a new widget gets a working settings screen for free — nothing here knows
   what a chart or a date filter actually is. */
export function ConfigureModal({
  instance,
  data,
  onSave,
  onClose,
}: {
  instance: WidgetInstance;
  data: PanelData;
  onSave: (next: { title?: string; settings: WidgetSettings }) => void;
  onClose: () => void;
}) {
  const def = REGISTRY_BY_ID[instance.id];
  const [title, setTitle] = useState(instance.title ?? def?.label ?? "");
  const [settings, setSettings] = useState<WidgetSettings>({ ...def?.defaults, ...instance.settings });

  if (!def) return null;
  const Preview = def.Body;
  const patch = (p: WidgetSettings) => setSettings((s) => ({ ...s, ...p }));

  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <span className={`grid h-6 w-6 place-items-center rounded-lg ${def.tint}`}>
            <def.Icon className="h-3.5 w-3.5" />
          </span>
          Set up “{def.label}”
        </span>
      }
      subtitle={def.blurb}
      onClose={onClose}
      width={800}
      footer={
        <>
          <button
            onClick={() => { setSettings({ ...def.defaults }); setTitle(def.label); }}
            className="flex items-center gap-1.5 rounded-lg border border-dark-border2 px-3 py-1.5 text-[11px] font-semibold text-dark-text3 transition-colors hover:text-dark-text"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset
          </button>
          <div className="flex-1" />
          <button
            onClick={onClose}
            className="rounded-lg border border-dark-border2 px-3.5 py-1.5 text-[11px] font-semibold text-dark-text2 transition-colors hover:text-dark-text"
          >
            Cancel
          </button>
          <button
            onClick={() => onSave({ title: title.trim() || undefined, settings })}
            className="rounded-lg bg-dark-accent px-4 py-1.5 text-[11px] font-bold text-white shadow-sm transition-opacity hover:opacity-90"
          >
            Save changes
          </button>
        </>
      }
    >
      <div className="grid h-[620px] max-h-[calc(86vh-128px)] grid-cols-[1fr_300px] overflow-hidden">
        {/* live preview on a dotted canvas so it reads as "the thing itself" */}
        <div
          className="flex min-h-0 items-start justify-center overflow-y-auto p-6"
          style={{
            backgroundImage: "radial-gradient(circle at 1px 1px, rgb(148 163 184 / .22) 1px, transparent 0)",
            backgroundSize: "20px 20px",
          }}
        >
          <div className="w-[268px] overflow-hidden rounded-xl border border-dark-accent/60 bg-dark-bg2 shadow-xl ring-4 ring-dark-accent/15">
            <div className="flex items-center gap-2 border-b border-dark-border px-2.5 py-2">
              <span className={`grid h-5 w-5 place-items-center rounded-md ${def.tint}`}>
                <def.Icon className="h-3 w-3" />
              </span>
              <span className={`text-[9px] font-semibold uppercase tracking-[0.1em] ${def.accent}`}>
                {title || def.label}
              </span>
            </div>
            <div className="p-2.5">
              <Preview settings={settings} data={data} onSettingsChange={patch} />
            </div>
          </div>
        </div>

        {/* form */}
        <div className="min-h-0 overflow-y-auto border-l border-dark-border bg-dark-bg3/40 p-4">
          <p className="mb-3 text-[8.5px] font-semibold uppercase tracking-[0.11em] text-dark-text3">Settings</p>

          <label className="mb-4 block">
            <span className="mb-1.5 block text-[10.5px] text-dark-text3">Name shown on the card</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={def.label}
              className="w-full rounded-lg border border-dark-border2 bg-dark-bg px-2.5 py-1.5 text-[11.5px] text-dark-text outline-none transition-colors placeholder:text-dark-text3 focus:border-dark-accent"
            />
          </label>

          {def.fields.length === 0 ? (
            <p className="rounded-lg border border-dashed border-dark-border2 p-3 text-[10.5px] leading-relaxed text-dark-text3">
              This one has nothing to configure — it just shows the latest numbers from the board.
            </p>
          ) : (
            def.fields.map((f) => <Field key={f.key} field={f} settings={settings} patch={patch} />)
          )}
        </div>
      </div>
    </Modal>
  );
}

function Field({
  field,
  settings,
  patch,
}: {
  field: SettingField;
  settings: WidgetSettings;
  patch: (p: WidgetSettings) => void;
}) {
  const value = settings[field.key];

  return (
    <div className="mb-4">
      <span className="mb-1.5 block text-[10.5px] text-dark-text3">{field.label}</span>

      {field.type === "select" && (
        <div className="grid gap-1.5">
          {field.options.map((o) => {
            const active = String(value ?? "") === o.value;
            return (
              <button
                key={o.value}
                onClick={() => patch({ [field.key]: o.value })}
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11px] font-semibold transition-all ${
                  active
                    ? "border-dark-accent bg-dark-accent/15 text-dark-accent"
                    : "border-dark-border2 bg-dark-bg text-dark-text2 hover:border-dark-accent/40 hover:text-dark-text"
                }`}
              >
                <span
                  className={`grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border ${
                    active ? "border-dark-accent" : "border-dark-border2"
                  }`}
                >
                  {active && <span className="h-1.5 w-1.5 rounded-full bg-dark-accent" />}
                </span>
                {o.label}
              </button>
            );
          })}
        </div>
      )}

      {field.type === "toggle" && (
        <button
          onClick={() => patch({ [field.key]: !value })}
          className="flex w-full items-center gap-2.5 rounded-lg border border-dark-border2 bg-dark-bg px-2.5 py-1.5"
        >
          <span
            className={`relative h-[18px] w-[32px] shrink-0 rounded-full transition-colors ${
              value ? "bg-dark-accent" : "bg-dark-bg3"
            }`}
          >
            <span
              className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-all ${
                value ? "left-[16px]" : "left-[2px]"
              }`}
            />
          </span>
          <span className="text-[11px] font-semibold text-dark-text2">{value ? "On" : "Off"}</span>
        </button>
      )}

      {field.type === "chips" && (
        <div className="flex flex-wrap gap-1.5">
          {field.options.map((o) => {
            const list = Array.isArray(value) ? (value as string[]) : [];
            const on = list.includes(o.value);
            return (
              <button
                key={o.value}
                onClick={() =>
                  patch({ [field.key]: on ? list.filter((v) => v !== o.value) : [...list, o.value] })
                }
                aria-pressed={on}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10.5px] transition-all ${
                  on
                    ? "border-dark-accent bg-dark-accent/15 text-dark-accent"
                    : "border-dark-border2 bg-dark-bg text-dark-text2 hover:border-dark-accent/40"
                }`}
              >
                {on && <Check className="h-3 w-3" />}
                {o.label}
              </button>
            );
          })}
        </div>
      )}

      {field.type === "text" && (
        <input
          value={String(value ?? "")}
          onChange={(e) => patch({ [field.key]: e.target.value })}
          placeholder={field.placeholder}
          className="w-full rounded-lg border border-dark-border2 bg-dark-bg px-2.5 py-1.5 text-[11.5px] text-dark-text outline-none placeholder:text-dark-text3 focus:border-dark-accent"
        />
      )}

      {field.help && <p className="mt-1.5 text-[9.5px] leading-relaxed text-dark-text3">{field.help}</p>}
    </div>
  );
}
