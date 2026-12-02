import { useEffect, useRef, useState } from "react";

export function TitleInput({ value, disabled, onSave, max = 300 }: { value: string; disabled: boolean; onSave: (text: string) => Promise<boolean>; max?: number }) {
  const [text, setText] = useState(value);
  const cancelled = useRef(false);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (cancelled.current) { cancelled.current = false; return; }
    const next = text.trim();
    if (!next) { setText(value); return; }
    if (next !== value) void onSave(next).then((ok) => { if (!ok) setText(value); });
  };
  if (disabled) return <h2 className="tm-ttl">{value}</h2>;
  return (
    <>
    <div className="tm-title-editor">
      <span className="tm-ttl-input tm-title-measure" aria-hidden="true">{text || " "}</span>
      <textarea rows={1} data-esc-local autoComplete="off" className="tm-ttl-input" value={text} aria-label="Title" maxLength={max}
        onChange={(e) => setText(e.target.value.replace(/\n/g, " "))} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape") { e.nativeEvent.stopPropagation(); cancelled.current = true; setText(value); e.currentTarget.blur(); }
        }} />
    </div>
    {text.length >= max && <p className="tm-limit" role="status">Maximum {max} characters reached.</p>}
    </>
  );
}
