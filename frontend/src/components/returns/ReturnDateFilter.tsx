import { TemplateDateControls } from "../custom-pages/Filters";
import { returnDateRange, validReturnDateRange, type ReturnDatePreset, type ReturnDateRange } from "../../lib/returnDates";

export default function ReturnDateFilter({ preset, range, today, timezone, onChange }: {
  preset: ReturnDatePreset;
  range: ReturnDateRange;
  today: string;
  timezone: string;
  onChange: (preset: ReturnDatePreset, range: ReturnDateRange) => void;
}) {
  const options: { key: ReturnDatePreset; label: string }[] = [
    ...([7, 14, 30, 60, 90] as const).map(days => ({ key: `${days}d` as ReturnDatePreset, label: `${days}d` })),
    { key: "today", label: "Today" }, { key: "week", label: "This week" },
    { key: "month", label: "This month" }, { key: "all", label: "All" },
  ];
  return <div className="flex flex-wrap items-center gap-2 text-xs" title={timezone ? `Reporting timezone: ${timezone}` : undefined}>
    <TemplateDateControls
      presets={options.map(option => ({ ...option, active: preset === option.key, onSelect: () => onChange(option.key, returnDateRange(option.key, today)) }))}
      dateRange={{ startDate: range.start, endDate: range.end, presetsInCalendar: true, ariaLabel: "Return date range", onChange: (start, end) => {
        if (!start && !end) onChange("all", { start, end });
        else if (validReturnDateRange({ start, end })) onChange("custom", { start, end });
      } }}
    />
  </div>;
}
