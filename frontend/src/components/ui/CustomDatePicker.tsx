import React, { useState, useRef, useEffect } from "react";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { parseDateSafe } from "../../lib/dates";

interface CustomDatePickerProps {
  value: string; // ISO string expected
  onChange: (dateStr: string) => void;
  withTime?: boolean;
  className?: string;
}
export function CustomDatePicker({ value, onChange, withTime = false, className = "" }: CustomDatePickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  // Parse initial date (date-only "YYYY-MM-DD" strings are treated as local dates)
  const initialDate = parseDateSafe(value) ?? new Date();
  const [currentMonth, setCurrentMonth] = useState(new Date(initialDate.getFullYear(), initialDate.getMonth(), 1));
  const [selectedDate, setSelectedDate] = useState<Date | null>(parseDateSafe(value));
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Sync selectedDate and currentMonth when value or isOpen changes
  useEffect(() => {
    if (value) {
      const parsed = parseDateSafe(value);
      if (parsed) {
        setSelectedDate(parsed);
        setCurrentMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
      }
    } else {
      setSelectedDate(null);
    }
  }, [value, isOpen]);

  const daysInMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 0).getDate();
  const firstDayOfMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), 1).getDay();

  const prevMonth = () => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1));
  const nextMonth = () => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1));

  const handleDateClick = (day: number) => {
    const newDate = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), day);
    if (selectedDate && withTime) {
      // Preserve time
      newDate.setHours(selectedDate.getHours(), selectedDate.getMinutes());
    } else if (withTime) {
      // Default time to 12:00 PM if no date was selected yet
      newDate.setHours(12, 0);
    }
    
    setSelectedDate(newDate);
    onChange(newDate.toISOString()); // Call onChange immediately!
    if (!withTime) {
      setIsOpen(false);
    }
  };

  const handleTimeChange = (type: 'hours' | 'minutes', val: string) => {
    if (!selectedDate) return;
    const newDate = new Date(selectedDate);
    if (type === 'hours') newDate.setHours(parseInt(val));
    if (type === 'minutes') newDate.setMinutes(parseInt(val));
    setSelectedDate(newDate);
    onChange(newDate.toISOString()); // Call onChange immediately!
  };
  const handleApply = () => {
    if (selectedDate) {
      onChange(selectedDate.toISOString());
    }
    setIsOpen(false);
  };

  const handleClear = () => {
    setSelectedDate(null);
    onChange("");
    setIsOpen(false);
  };

  const isSelected = (day: number) => {
    if (!selectedDate) return false;
    return (
      selectedDate.getDate() === day &&
      selectedDate.getMonth() === currentMonth.getMonth() &&
      selectedDate.getFullYear() === currentMonth.getFullYear()
    );
  };

  const formatDisplay = () => {
    if (!value) return "Select Deadline";
    const d = parseDateSafe(value);
    if (!d) return "Select Deadline";
    if (withTime) return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      <div 
        className={`flex items-center gap-2 px-3 py-2 bg-dark-bg/50 border border-dark-border rounded-lg text-sm text-dark-text cursor-pointer hover:border-indigo-500/50 transition-all ${isOpen ? "border-indigo-500 ring-1 ring-indigo-500/20 bg-dark-bg" : ""}`}
        onClick={() => setIsOpen(!isOpen)}
      >
        <CalendarIcon size={14} className="text-dark-text3" />
        <span className={value ? "text-dark-text" : "text-dark-text3"}>{formatDisplay()}</span>
      </div>

      {isOpen && (
        <div className="absolute z-50 right-0 mt-2 p-4 bg-dark-bg2 border border-dark-border rounded-xl shadow-2xl shadow-black/60 w-72 animate-in fade-in slide-in-from-top-2">
          
          <div className="flex items-center justify-between mb-4">
            <button onClick={prevMonth} className="p-1 hover:bg-dark-bg3 rounded text-dark-text3 hover:text-dark-text"><ChevronLeft size={16} /></button>
            <div className="font-bold text-sm">
              {currentMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
            </div>
            <button onClick={nextMonth} className="p-1 hover:bg-dark-bg3 rounded text-dark-text3 hover:text-dark-text"><ChevronRight size={16} /></button>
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
              const selected = isSelected(day);
              
              return (
                <div 
                  key={day}
                  onClick={() => handleDateClick(day)}
                  className={`w-8 h-8 flex items-center justify-center mx-auto cursor-pointer rounded-full transition-colors ${selected ? "bg-indigo-500 text-white font-bold shadow-lg shadow-indigo-500/30" : "text-dark-text hover:bg-dark-bg3"}`}
                >
                  {day}
                </div>
              );
            })}
          </div>

          {withTime && selectedDate && (
            <div className="mt-4 pt-4 border-t border-dark-border/50 flex items-center justify-center gap-2">
              <Clock size={14} className="text-dark-text3" />
              <select 
                className="bg-dark-bg border border-dark-border rounded px-2 py-1 text-sm outline-none"
                value={selectedDate.getHours().toString().padStart(2, "0")}
                onChange={e => handleTimeChange('hours', e.target.value)}
              >
                {Array.from({length: 24}).map((_, i) => (
                  <option key={i} value={i.toString().padStart(2, "0")}>{i.toString().padStart(2, "0")}</option>
                ))}
              </select>
              <span>:</span>
              <select 
                className="bg-dark-bg border border-dark-border rounded px-2 py-1 text-sm outline-none"
                value={selectedDate.getMinutes().toString().padStart(2, "0")}
                onChange={e => handleTimeChange('minutes', e.target.value)}
              >
                {Array.from({length: 12}).map((_, i) => (
                  <option key={i * 5} value={(i * 5).toString().padStart(2, "0")}>{(i * 5).toString().padStart(2, "0")}</option>
                ))}
              </select>
            </div>
          )}

          {withTime && (
            <div className="flex items-center justify-end gap-2 mt-4 pt-4 border-t border-dark-border/50">
              <button onClick={handleClear} className="px-3 py-1.5 text-xs font-semibold text-dark-text3 hover:text-white transition-colors">Clear</button>
              <button onClick={handleApply} className="btn-primary py-1.5 px-4" disabled={!selectedDate}>Apply</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
