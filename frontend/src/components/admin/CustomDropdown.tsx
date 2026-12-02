import React, { useState, useRef, useEffect } from "react";
import { ChevronDown, Check } from "lucide-react";

interface CustomDropdownProps {
  label: string;
  icon: any;
  options: string[];
  value: string;
  onChange: (val: string) => void;
}

export const CustomDropdown: React.FC<CustomDropdownProps> = ({ label, icon: Icon, options, value, onChange }) => {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  return (
    <div className="relative" ref={dropdownRef}>
      <button 
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={`flex items-center gap-2 px-3 py-1.5 bg-dark-bg3 border ${value !== 'All' && value !== 'Timeframe' ? 'border-dark-border2 text-dark-text shadow-[0_0_8px_rgba(99,102,241,0.3)]' : 'border-dark-border text-dark-text2'} rounded-md text-sm hover:bg-dark-border2 transition-all shadow-sm active:scale-95`}
      >
        <Icon size={14} className={value !== 'All' && value !== 'Timeframe' ? 'text-dark-text' : 'text-dark-text2'} /> 
        {value === 'All' ? label : value} 
        <ChevronDown size={14} className={`text-dark-text3 ml-1 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      
      {isOpen && (
        <div className="absolute left-0 top-full mt-2 w-52 bg-dark-bg2 border border-dark-border rounded-lg shadow-2xl overflow-hidden z-[99] animate-in fade-in zoom-in-95 duration-100">
          <div className="px-3 py-2 border-b border-dark-border bg-dark-bg/50">
            <span className="text-xs font-semibold text-dark-text3 uppercase tracking-wider">{label}</span>
          </div>
          <div className="max-h-60 overflow-y-auto">
            {options.map((opt) => (
               <button
                type="button"
                key={opt}
                onClick={() => { onChange(opt); setIsOpen(false); }}
                className="w-full text-left px-3 py-2.5 text-sm text-dark-text2 hover:text-dark-text hover:bg-dark-bg3 transition-colors flex items-center justify-between"
              >
                {opt}
                {value === opt && <Check size={14} className="text-emerald-400" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
