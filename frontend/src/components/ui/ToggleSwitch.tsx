export function ToggleSwitch({ checked, onChange, disabled, label, tone = "indigo" }: {
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  label?: string;
  tone?: "indigo" | "emerald" | "amber";
}) {
  const onTone = tone === "emerald"
    ? "bg-emerald-500 border-emerald-400/60"
    : tone === "amber"
      ? "bg-amber-500 border-amber-400/60"
      : "bg-indigo-500 border-indigo-400/60";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-switch-tone={tone}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={`permission-switch relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full border transition-colors duration-150 ${
        checked ? onTone : "bg-dark-bg3/80 border-dark-border2"
      } ${disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"}`}
    >
      <span
        className={`permission-switch-knob inline-block h-[12px] w-[12px] rounded-full shadow-sm transition-all duration-150 ${
          checked ? "translate-x-[16px] bg-white" : "translate-x-[3px] bg-dark-text3"
        }`}
      />
    </button>
  );
}
