
import { Children, isValidElement, useContext, useEffect, useRef, type ReactNode } from "react";
import { OrderFilterDisplayContext, orderFilterWidth } from "../../lib/orderFilterDisplay";

import { CustomDropdown, type DropdownOption } from "../ui/CustomDropdown";
import "./ProductSelect.css";

type Props = {
  autoFocus?: boolean;
  id?: string;
  "aria-busy"?: boolean | "true" | "false";
  "aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling";
  value: string | number;
  children: ReactNode;
  onChange: (event: { target: { value: string } }) => void;
  className?: string;
  menuClassName?: string;
  title?: string;
  disabled?: boolean;
  "aria-label"?: string;
};

// Keep the existing options and change handlers alongside each product control.
export default function ProductSelect({ id, "aria-busy": ariaBusy, "aria-invalid": ariaInvalid, value, children, onChange, className = "input-field h-9", menuClassName = "", title, disabled, "aria-label": ariaLabel, autoFocus }: Props) {
  const compactFilter = useContext(OrderFilterDisplayContext);
  const anchorRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus && !disabled) anchorRef.current?.querySelector<HTMLElement>('[role="combobox"], button, [tabindex="0"]')?.focus(); }, [autoFocus, disabled]);
  const options: DropdownOption[] = Children.toArray(children).flatMap(child => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(child)) return [];
    const label = Children.toArray(child.props.children).join("");
    return [{ value: String(child.props.value ?? label), label, disabled: child.props.disabled }];
  });
  const label = ariaLabel || title || "Choose an option";
  const selected = options.some(option => option.value === String(value)) ? String(value) : options[0]?.value ?? "";

  return <div id={id} aria-busy={ariaBusy} aria-invalid={ariaInvalid} ref={anchorRef} className={`product-select ${className}`} style={compactFilter ? { width: orderFilterWidth(options.map(option => option.label)), minWidth: 0, maxWidth: "100%", flex: "0 1 auto" } : undefined} title={title} data-disabled={disabled || undefined}>
    <CustomDropdown
      value={selected} options={options} disabled={disabled} ariaLabel={label}
      className="h-full w-full" menuClassName={`product-select-menu ${menuClassName}`} portal
      matchTriggerWidth anchorRef={anchorRef}
      searchable={options.length > 8} searchPlaceholder="Search options…"
      onChange={next => onChange({ target: { value: next } })}
    />
  </div>;
}
