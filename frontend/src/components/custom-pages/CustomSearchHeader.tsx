import React from "react";
import { Search, X } from "lucide-react";

interface CustomSearchHeaderProps {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  totalCount?: number;
  title?: string;
}

export const CustomSearchHeader: React.FC<CustomSearchHeaderProps> = ({
  value,
  onChange,
  placeholder = "Search table data...",
  totalCount,
  title,
}) => {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border bg-dark-bg2 px-4 py-3">
      <div className="flex items-center gap-3">
        {title && (
          <h2 className="text-xs font-bold tracking-tight text-dark-text">
            {title}
          </h2>
        )}
        {totalCount !== undefined && (
          <span className="inline-flex items-center rounded-full bg-indigo-500/10 px-2.5 py-0.5 text-xs font-medium text-indigo-400 border border-indigo-500/20">
            {totalCount.toLocaleString()} items
          </span>
        )}
      </div>

      <div className="relative min-w-[240px] max-w-md flex-1">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" size={15} />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-lg border border-dark-border bg-dark-bg3 py-1.5 pl-9 pr-8 text-xs text-dark-text placeholder-dark-text3 transition-colors focus:border-indigo-500 focus:outline-none"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange("")}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-dark-text3 hover:text-dark-text"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
};
