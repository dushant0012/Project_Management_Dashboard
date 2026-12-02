import { Children, isValidElement, useRef, useState, type ReactNode, type SelectHTMLAttributes } from "react";
import { CustomDropdown, type DropdownOption } from "../ui/CustomDropdown";

type Props = Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "onBlur"> & {
  onChange?: (event: { target: { value: string } }) => void;
  onBlur?: () => void;
};

// Keep option definitions beside their filters; reuse the shared floating menu.
export function InventorySelect({ children, value, onChange, onBlur, className = "", disabled, required, name, id, "aria-label": label }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [invalid, setInvalid] = useState(false);
  const options: DropdownOption[] = Children.toArray(children).flatMap(child => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode }>(child)) return [];
    const text = Children.toArray(child.props.children).join("");
    return [{ value: String(child.props.value ?? text), label: text }];
  });
  return <div ref={root} id={id} className={`inventory-select ${className}`} data-invalid={invalid || undefined} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node)) onBlur?.();
  }}>
    <CustomDropdown value={String(value ?? "")} options={options} disabled={disabled} ariaLabel={label || name || "Choose an option"}
      menuClassName="inventory-select-menu" searchable={options.length > 8} searchPlaceholder={`Search ${(label || "options").toLowerCase()}…`} portal
      onChange={next => { setInvalid(false); onChange?.({ target: { value: next } }); }} />
    {(required || name) && <input className="sr-only" tabIndex={-1} aria-hidden="true" name={name} value={String(value ?? "")} required={required} disabled={disabled}
      onChange={() => {}} onInvalid={event => { event.preventDefault(); setInvalid(true); root.current?.querySelector<HTMLElement>('[role="button"]')?.focus(); }} />}
    {invalid && <span role="alert" className="mt-1 block text-[10px] text-red-600">Choose an option.</span>}
  </div>;
}
