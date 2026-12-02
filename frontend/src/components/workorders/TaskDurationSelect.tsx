import React from "react";
import { Clock } from "lucide-react";

const DURATION_OPTIONS = [
  { value: 0, label: "None" },
  { value: 5, label: "5m" },
  { value: 10, label: "10m" },
  { value: 15, label: "15m" },
  { value: 30, label: "30m" },
  { value: 45, label: "45m" },
  { value: 60, label: "1h" },
  { value: 120, label: "2h" },
  { value: 180, label: "3h" },
  { value: 240, label: "4h" },
  { value: 300, label: "5h+" },
];

interface TaskDurationSelectProps {
  value?: number | null;
  onChange: (minutes: number) => void;
  disabled?: boolean;
  size?: "xs" | "sm";
  showIcon?: boolean;
  className?: string;
}

export function formatTaskDuration(minutes?: number | null) {
  const value = Number(minutes || 0);
  const option = DURATION_OPTIONS.find(item => item.value === value);
  if (option) return option.label;
  if (value >= 60) {
    const hours = value / 60;
    return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
  }
  return value > 0 ? `${value}m` : "None";
}

export default function TaskDurationSelect({
  value,
  onChange,
  disabled = false,
  size = "xs",
  showIcon = true,
  className = "",
}: TaskDurationSelectProps) {
  const heightClass = size === "sm" ? "h-8 text-[11px]" : "h-6 text-[10px]";
  const iconSize = size === "sm" ? 12 : 10;

  return (
    <label
      className={`inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-1.5 text-slate-900 dark:border-white/15 dark:bg-slate-900 dark:text-white ${heightClass} ${disabled ? "opacity-50" : ""} ${className}`}
      title={`Time: ${formatTaskDuration(value)}`}
      onClick={event => event.stopPropagation()}
    >
      {showIcon && <Clock size={iconSize} className="shrink-0 text-indigo-400" />}
      <select
        value={Number(value || 0)}
        disabled={disabled}
        onClick={event => event.stopPropagation()}
        onChange={event => onChange(Number(event.target.value))}
        className="h-full min-w-[54px] border-0 bg-transparent p-0 text-inherit outline-none focus:ring-0 disabled:cursor-not-allowed"
      >
        {DURATION_OPTIONS.map(option => (
          <option key={option.value} className="bg-white text-slate-900 dark:bg-slate-900 dark:text-white" value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
