import { AnchoredPopover } from "./AnchoredPopover";
import React, { useState, useRef, useEffect } from "react";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight } from "lucide-react";

interface CustomDateRangePickerProps {
  startDate: string;
  endDate: string;
  onChange: (start: string, end: string) => void;
  className?: string;
  inline?: boolean;
  iconOnly?: boolean;
  singleDate?: boolean;
  maxDate?: string;
  open?: boolean;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  onOpenChange?: (open: boolean) => void;
  renderPresets?: (resetSelection: () => void) => React.ReactNode;
}

export function CustomDateRangePicker({ startDate, endDate, onChange, className = "", inline = false, iconOnly = true, singleDate = false, maxDate, open, disabled = false, placeholder = "Date range", ariaLabel = "Date range", onOpenChange, renderPresets }: CustomDateRangePickerProps) {
  const toLocalDateStr = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  const parseLocalDate = (str: string) => {
    const [y, m, d] = str.split("-").map(Number);
    return new Date(y, m - 1, d);
  };

  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const setIsOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const calendarRef = useRef<HTMLDivElement>(null);
  const close = () => {
    setIsOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const hasPresets = Boolean(renderPresets);
  const visibleDate = hasPresets ? endDate || startDate : startDate || endDate;
  const initialDate = visibleDate ? parseLocalDate(visibleDate) : new Date();
  const [currentMonth, setCurrentMonth] = useState(new Date(initialDate.getFullYear(), initialDate.getMonth(), 1));

  // Selection state while interacting with the calendar
  const [tempStart, setTempStart] = useState<Date | null>(startDate ? parseLocalDate(startDate) : null);
  const [tempEnd, setTempEnd] = useState<Date | null>(endDate ? parseLocalDate(endDate) : null);
  const [hoverDate, setHoverDate] = useState<Date | null>(null);
  const [selectionVersion, setSelectionVersion] = useState(0);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    if (!isOpen || !inline) return;
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen, inline, onOpenChange, open]);

  // Selecting the current preset must also discard any draft and reset the month.
  useEffect(() => {
    if (!isOpen) return;
    const date = visibleDate ? parseLocalDate(visibleDate) : new Date();
    setCurrentMonth(new Date(date.getFullYear(), date.getMonth(), 1));
    setHoverDate(null);
    setTempStart(startDate ? parseLocalDate(startDate) : null);
    setTempEnd(endDate ? parseLocalDate(endDate) : null);
  }, [startDate, endDate, isOpen, visibleDate, selectionVersion]);

  const daysInMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 0).getDate();
  const firstDayOfMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), 1).getDay();
  const followingMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1);

  const prevMonth = () => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1));
  const nextMonth = () => setCurrentMonth(followingMonth);

  const handleDateClick = (day: number) => {
    const clickedDate = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), day);
    
    if (singleDate || !tempStart || tempEnd) {
      // Start new selection
      setTempStart(clickedDate);
      setTempEnd(null);
    } else {
      // Complete selection
      if (clickedDate < tempStart) {
        setTempEnd(tempStart);
        setTempStart(clickedDate);
      } else {
        setTempEnd(clickedDate);
      }
    }
  };

  const handleApply = () => {
    if (tempStart) {
      const startStr = toLocalDateStr(tempStart);
      const endStr = !singleDate && tempEnd ? toLocalDateStr(tempEnd) : startStr;
      onChange(startStr, endStr);
    } else {
      onChange("", tempEnd ? toLocalDateStr(tempEnd) : "");
    }
    close();
  };

  const handleClear = () => {
    setTempStart(null);
    setTempEnd(null);
    onChange("", "");
    close();
  };

  const formatDateStr = (dateStr: string, includeYear = singleDate) => {
    if (!dateStr) return "";
    return parseLocalDate(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric", year: includeYear ? "numeric" : undefined });
  };

  const isSelected = (day: number) => {
    const d = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), day);
    if (tempStart && d.getTime() === tempStart.getTime()) return true;
    if (!singleDate && tempEnd && d.getTime() === tempEnd.getTime()) return true;
    return false;
  };

  const isInRange = (day: number) => {
    if (!tempStart) return false;
    const d = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), day);
    const end = tempEnd || hoverDate;
    if (!end) return false;
    
    const startT = tempStart.getTime();
    const endT = end.getTime();
    const dT = d.getTime();
    
    return (dT > Math.min(startT, endT) && dT < Math.max(startT, endT));
  };

  const displayText = singleDate ? formatDateStr(startDate) || placeholder : startDate
    ? `${formatDateStr(startDate)} - ${endDate ? formatDateStr(endDate) : formatDateStr(startDate)}`
    : endDate ? `Until ${formatDateStr(endDate)}` : placeholder;

  const draftStart = tempStart ? toLocalDateStr(tempStart) : "";
  const draftEnd = tempEnd ? toLocalDateStr(tempEnd) : "";
  const draftChanged = draftStart !== startDate || (!singleDate && draftEnd !== endDate);
  const showYear = singleDate || Boolean(tempStart && tempEnd && tempStart.getFullYear() !== tempEnd.getFullYear());
  const displayedStart = formatDateStr(draftStart, showYear);
  const displayedEnd = formatDateStr(draftEnd, showYear);
  const selectedDates = displayedStart
    ? !singleDate && displayedEnd && draftStart !== draftEnd ? `${displayedStart} – ${displayedEnd}` : displayedStart
    : displayedEnd ? `Until ${displayedEnd}` : "All dates";

  const calendarPanel = (
        <div ref={calendarRef} tabIndex={renderPresets ? -1 : undefined} role="dialog" aria-label={singleDate ? "Date calendar" : "Date range calendar"} className="w-full rounded-xl border border-dark-border bg-dark-bg2 p-4 text-dark-text shadow-2xl focus:outline-none"
          onKeyDown={event => {
            if (event.key !== "Escape" || !renderPresets) return;
            event.stopPropagation();
            close();
          }}>
          {renderPresets && <div className="mb-4">{renderPresets(() => setSelectionVersion(version => version + 1))}</div>}

          <div className="flex items-center justify-between mb-4">
            <button type="button" aria-label="Previous month" onClick={prevMonth} className="p-1 hover:bg-dark-bg3 rounded text-dark-text3 hover:text-dark-text"><ChevronLeft size={16} /></button>
            <div className="font-bold text-sm">
              {currentMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
            </div>
            <button type="button" aria-label="Next month" onClick={nextMonth} disabled={Boolean(maxDate && toLocalDateStr(followingMonth) > maxDate)} className="p-1 hover:bg-dark-bg3 rounded text-dark-text3 hover:text-dark-text disabled:cursor-not-allowed disabled:opacity-40"><ChevronRight size={16} /></button>
          </div>

          <div className="grid grid-cols-7 gap-1 mb-2 text-center text-[10px] font-bold text-dark-text3 uppercase tracking-wider">
            {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(d => <div key={d}>{d}</div>)}
          </div>

          <div className="grid grid-cols-7 gap-y-1 text-center text-sm">
            {Array.from({ length: firstDayOfMonth }).map((_, i) => (
              <div key={`empty-${i}`} />
            ))}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const date = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), day);
              const afterMax = Boolean(maxDate && toLocalDateStr(date) > maxDate);
              const selected = isSelected(day);
              const inRange = !singleDate && isInRange(day);
              
              let classes = "w-8 h-8 flex items-center justify-center mx-auto cursor-pointer rounded-full transition-colors relative z-10 ";
              
              if (selected) {
                classes += "bg-indigo-500 text-white font-bold shadow-sm";
              } else if (inRange) {
                // Range reads as one soft strip (below), not a block of filled circles.
                classes += "font-semibold text-indigo-700 hover:bg-indigo-500/15 dark:text-indigo-200";
              } else {
                classes += "text-dark-text hover:bg-dark-bg3";
              }

              return (
                <div key={day} className="relative py-0.5">
                  {/* Range background strip */}
                  {inRange && <div className="absolute inset-x-0 inset-y-1 z-0 bg-indigo-500/[0.07]"></div>}
                  
                  <button type="button" aria-label={date.toLocaleDateString("en-US")} aria-pressed={selected} disabled={afterMax}
                    className={`${classes} disabled:cursor-not-allowed disabled:opacity-40`}
                    onClick={() => handleDateClick(day)}
                    onMouseEnter={() => {
                      if (!singleDate && !afterMax && tempStart && !tempEnd) {
                        setHoverDate(date);
                      }
                    }}
                    onMouseLeave={() => setHoverDate(null)}
                  >
                    {day}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2 mt-4 pt-4 border-t border-dark-border/50">
            {hasPresets && <span role="status" className="mr-auto min-w-0 text-xs font-medium text-dark-text2">{selectedDates}</span>}
            <button type="button" onClick={handleClear} className="px-3 py-1.5 text-xs font-semibold text-dark-text3 hover:text-dark-text transition-colors">Clear</button>
            <button type="button" onClick={handleApply} disabled={hasPresets && !draftChanged} className="btn-primary py-1.5 px-4 disabled:cursor-not-allowed disabled:opacity-40">Apply</button>
          </div>
        </div>
  );

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title={displayText}
        // Opens on click only; passing the pointer over the icon does nothing.
        className={`flex h-9 items-center gap-2 whitespace-nowrap rounded-xl border border-dark-border bg-dark-bg/50 ${iconOnly ? "w-9 justify-center" : "px-3"} text-[11px] font-bold text-dark-text shadow-sm transition-all hover:border-indigo-500/50 disabled:cursor-not-allowed disabled:opacity-45 ${isOpen ? "border-indigo-500 bg-dark-bg ring-1 ring-indigo-500/20" : ""}`}
        onClick={() => setIsOpen(!isOpen)}
      >
        <CalendarIcon size={14} className="text-dark-text3" />
        {!iconOnly && <span className={startDate || endDate ? "text-dark-text" : "text-dark-text3"}>{displayText}</span>}
      </button>

      {isOpen && (inline ? calendarPanel : <AnchoredPopover anchorRef={containerRef} width={320} onClose={() => setIsOpen(false)} initialFocusRef={renderPresets ? calendarRef : undefined}>{calendarPanel}</AnchoredPopover>)}
    </div>
  );
}
