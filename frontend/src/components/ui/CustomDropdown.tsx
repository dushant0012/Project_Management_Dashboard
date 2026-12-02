import { OrderFilterDisplayContext, orderFilterLabel, orderFilterWidth } from "../../lib/orderFilterDisplay";
import React, { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Check, Search } from "lucide-react";
import { anchoredPopoverPosition } from "./anchoredPopoverPosition";

const CUSTOM_DROPDOWN_OPEN_EVENT = "custom-dropdown:open";

export interface DropdownOption {
  disabled?: boolean;
  value: string;
  label: string;
  icon?: React.ReactNode;
  colorClass?: string;
}

interface CustomDropdownProps {
  value: string;
  onChange: (val: string) => void;
  options: DropdownOption[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  rows?: number;
  align?: "start" | "end";
  ariaLabel?: string;
  portal?: boolean;
  menuClassName?: string;
  matchTriggerWidth?: boolean;
  menuMinWidth?: number;
  anchorRef?: React.RefObject<HTMLElement | null>;
  /** Match `.input-field` (search boxes) instead of the compact button style. */
  appearance?: "default" | "input";
}

export function CustomDropdown({ value, onChange, options: rawOptions, placeholder = "Select...", className = "", disabled = false, searchable = false, searchPlaceholder = "Search...", rows, align = "start", ariaLabel, portal = false, menuClassName = "", matchTriggerWidth = false, menuMinWidth, anchorRef, appearance = "default" }: CustomDropdownProps) {
  const compactFilter = React.useContext(OrderFilterDisplayContext);
  const options = useMemo(() => compactFilter ? rawOptions.map(option => ({ ...option, label: orderFilterLabel(option.label) })) : rawOptions, [rawOptions, compactFilter]);
  const [isOpen, setIsOpen] = useState(false);
  const [openUpwards, setOpenUpwards] = useState(false);
  const [query, setQuery] = useState("");
  const dropdownRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPosition, setMenuPosition] = useState<React.CSSProperties>({});
  const dropdownId = useRef(`dropdown-${Math.random().toString(36).slice(2)}`);

  const selectedOption = options.find(o => o.value === value);
  const closeMenu = () => {
    setIsOpen(false);
    setQuery("");
    dropdownRef.current?.querySelector<HTMLElement>('[role="button"]')?.focus();
  };
  useLayoutEffect(() => {
    if (!isOpen || !portal) return;
    const anchor = anchorRef?.current || dropdownRef.current;
    if (!anchor) return;
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const bounds = { left: rect.left / zoom, top: rect.top / zoom, bottom: rect.bottom / zoom, width: rect.width / zoom };
      const width = matchTriggerWidth ? bounds.width : Math.max(bounds.width, menuMinWidth ?? (compactFilter ? 150 : 200));
      const position = anchoredPopoverPosition({ ...bounds, left: align === "end" ? rect.right / zoom - width : bounds.left }, { width: document.documentElement.clientWidth / zoom, height: window.innerHeight / zoom }, menuRef.current?.scrollHeight || 220, width);
      setMenuPosition({ position: "fixed", ...position, minWidth: Math.min(bounds.width, position.width), ...(matchTriggerWidth ? { maxWidth: position.width } : {}), zIndex: 12000 });
    };
    update();
    const observer = new ResizeObserver(update);
    // A sidebar transition moves the trigger by resizing its ancestors.
    for (let element: HTMLElement | null = anchor; element; element = element.parentElement) observer.observe(element);
    if (menuRef.current) observer.observe(menuRef.current);
    return () => observer.disconnect();
  }, [isOpen, portal, anchorRef, matchTriggerWidth, menuMinWidth, compactFilter, align]);
  useEffect(() => {
    if (!isOpen || !portal || menuPosition.position !== "fixed") return;
    const initial = searchable ? menuRef.current?.querySelector<HTMLInputElement>("input")
      : menuRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]:not(:disabled)')
        ?? menuRef.current?.querySelector<HTMLButtonElement>('button[role="option"]:not(:disabled)');
    initial?.focus({ preventScroll: true });
  }, [isOpen, portal, searchable, menuPosition.position]);
  const shownOptions = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized ? options.filter(option => option.label.toLowerCase().includes(normalized)) : options;
  }, [options, query]);

  useEffect(() => {
    if (!isOpen) return;
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("mousedown", handleClickOutside, true);
    return () => document.removeEventListener("mousedown", handleClickOutside, true);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const close = (event: Event) => {
      const anchor = anchorRef?.current || dropdownRef.current;
      if (event.type === "scroll" && event.target instanceof Element && !event.target.contains(anchor)) return;
      setIsOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); setIsOpen(false); dropdownRef.current?.querySelector<HTMLElement>('[role="button"]')?.focus(); }
    };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    document.addEventListener("keydown", escape);
    return () => { window.removeEventListener("resize", close); window.removeEventListener("scroll", close, true); document.removeEventListener("keydown", escape); };
  }, [isOpen, anchorRef]);

  useEffect(() => {
    if (!isOpen) return;
    const closeWhenAnotherOpens = (event: Event) => {
      if ((event as CustomEvent<string>).detail === dropdownId.current) return;
      setIsOpen(false);
      setQuery("");
    };
    window.addEventListener(CUSTOM_DROPDOWN_OPEN_EVENT, closeWhenAnotherOpens);
    return () => window.removeEventListener(CUSTOM_DROPDOWN_OPEN_EVENT, closeWhenAnotherOpens);
  }, [isOpen]);

  const handleToggle = () => {
    if (disabled) return;
    if (!isOpen && dropdownRef.current) {
      if (rows) setOpenUpwards(false);
      else {
        const rect = (anchorRef?.current || dropdownRef.current).getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        setOpenUpwards(spaceBelow < 220);
      }
      window.dispatchEvent(new CustomEvent(CUSTOM_DROPDOWN_OPEN_EVENT, { detail: dropdownId.current }));
    }
    setIsOpen(!isOpen);
    if (isOpen) setQuery("");
  };

  const menu = <div ref={menuRef} data-dropdown-owner={dropdownId.current} style={portal ? menuPosition : undefined} onKeyDown={event => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') || []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | undefined;
    if (event.key === "ArrowDown") next = (index + 1) % buttons.length;
    else if (event.key === "ArrowUp") next = (index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length);
    else if (event.target instanceof HTMLButtonElement && event.key === "Home") next = 0;
    else if (event.target instanceof HTMLButtonElement && event.key === "End") next = buttons.length - 1;
    else if (event.key === "Tab") closeMenu();
    if (next !== undefined && buttons.length) { event.preventDefault(); buttons[next]?.focus(); }
  }} className={`${menuClassName} ${portal ? "" : `absolute z-[100] min-w-full w-max ${align === "end" ? "right-0" : "left-0"} ${openUpwards ? "bottom-full mb-1" : "top-full mt-1"}`} max-w-[280px] overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/90 rounded-lg shadow-xl`}>
    {searchable && <div className="border-b border-dark-border p-2"><input value={query} onChange={event => setQuery(event.target.value)} placeholder={searchPlaceholder} className="input-field h-8 w-full text-xs" /></div>}
    <div role="listbox" aria-label={ariaLabel || placeholder} className="max-h-64 overflow-y-auto p-1">
      {shownOptions.map(option => <button key={option.value} type="button" role="option" disabled={option.disabled} aria-selected={option.value === value} onClick={event => { event.stopPropagation(); closeMenu(); onChange(option.value); }} className={`disabled:cursor-not-allowed disabled:opacity-40 flex min-h-8 w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-xs focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500 ${option.value === value ? "bg-indigo-50 font-semibold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300" : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"}`}><span className="flex items-center gap-1.5">{option.icon}<span className={option.colorClass}>{option.label}</span></span>{option.value === value && <Check size={12} className="shrink-0" />}</button>)}
      {!shownOptions.length && <p className="p-3 text-xs text-dark-text3">No matching values</p>}
    </div>
  </div>;
  return (
    <div className={`relative ${className}`} ref={dropdownRef} data-order-filter={compactFilter || undefined} style={compactFilter && !anchorRef ? { width: orderFilterWidth(options.map(option => option.label)), minWidth: 0, maxWidth: "100%", flex: "0 0 auto" } : undefined}>
      <div
        role="button"
        data-dropdown-trigger={dropdownId.current}
        tabIndex={disabled ? -1 : 0}
        onKeyDown={event => { if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); if (!isOpen) handleToggle(); else menuRef.current?.querySelector<HTMLButtonElement>('button[role="option"]:not(:disabled)')?.focus(); } }}
        aria-label={ariaLabel}
        title={selectedOption?.label || placeholder}
        aria-disabled={disabled || undefined}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        className={appearance === "input"
          ? `input-field flex w-full items-center justify-between gap-2 px-3 text-left text-xs font-normal ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"} ${isOpen ? "border-[rgb(var(--primary))]" : ""}`
          : `flex items-center justify-between gap-3 w-full px-2 py-1 bg-white border border-slate-200/90 rounded-lg text-xs font-semibold text-slate-800 shadow-xs dark:bg-slate-900/90 dark:border-slate-700/80 dark:text-slate-100 transition-all ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer hover:border-indigo-500/60"} ${isOpen ? "border-indigo-500 ring-2 ring-indigo-500/20 bg-white dark:bg-slate-900" : ""}`}
        onClick={handleToggle}
      >
        <div className="flex items-center gap-1.5 truncate">
          {selectedOption ? (
            <>
              {selectedOption.icon}
              <span className={selectedOption.colorClass || ""}>{selectedOption.label}</span>
            </>
          ) : (
            <span className={appearance === "input" ? "font-normal text-dark-text3" : "font-normal text-slate-400"}>{placeholder}</span>
          )}
        </div>
        <ChevronDown size={12} className={`${appearance === "input" ? "text-dark-text3" : "text-slate-400"} shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`} />
      </div>

      {isOpen && portal && createPortal(menu, document.body)}
      {isOpen && !portal && (
        <div data-dropdown-owner={dropdownId.current} className={`absolute z-[100] min-w-full w-max max-w-[280px] overflow-hidden ${align === "end" ? "right-0" : "left-0"} ${openUpwards ? "bottom-full mb-1" : "top-full mt-1"} bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/90 rounded-lg shadow-xl animate-in fade-in zoom-in-95 duration-100`}>
          {searchable && <div className="border-b border-slate-200 p-2 dark:border-slate-700/90"><div className="relative"><Search size={11} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" /><input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder={searchPlaceholder} className="input-field h-8 w-full pl-7 text-[10px]" /></div></div>}
          <div role="listbox" className={`${rows ? "overflow-y-auto" : "max-h-56 overflow-y-auto py-0.5"}`} style={rows ? { maxHeight: rows * 32 } : undefined}>
          {shownOptions.map(option => {
            const isSelected = option.value === value;
            return (
              <div
                key={option.value}
                role="option"
                aria-disabled={option.disabled || undefined}
                aria-selected={isSelected}
                className={`flex items-center justify-between px-2.5 text-xs cursor-pointer transition-colors ${rows ? "h-8" : "py-1"} ${isSelected ? "bg-indigo-50 text-indigo-700 font-extrabold dark:bg-indigo-500/20 dark:text-indigo-300" : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800/80"}`}
                onClick={() => {
                  if (option.disabled) return;
                  onChange(option.value);
                  setIsOpen(false);
                  setQuery("");
                }}
              >
                <div className="flex items-center gap-1.5 truncate">
                  {option.icon}
                  <span className={option.colorClass || ""}>{option.label}</span>
                </div>
                {isSelected && <Check size={12} className="text-indigo-600 dark:text-indigo-400 shrink-0 ml-1.5" />}
              </div>
            );
          })}
          {!shownOptions.length && <div className="px-3 py-4 text-center text-[10px] text-slate-400">No matching values</div>}
          </div>
        </div>
      )}
    </div>
  );
}
