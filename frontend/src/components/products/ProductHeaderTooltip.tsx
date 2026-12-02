import type { ReactNode } from "react";
import { ThemedTooltip } from "../ui/ThemedTooltip";

export function ProductHeaderTooltip({ label, description, children }: { label: string; description: string; children: ReactNode }) {
  return <ThemedTooltip content={<span className="block whitespace-normal text-left"><strong className="mb-1 block text-[11px]">{label}</strong>{description}</span>}>{children}</ThemedTooltip>;
}
