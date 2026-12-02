import { createContext } from "react";

// Only query controls use this presentation; source values and identifiers stay intact.
export const OrderFilterDisplayContext = createContext(false);
export function orderFilterLabel(label: string): string {
  if (!/^[a-z]+(?:_[a-z]+)+$/.test(label)) return label;
  const words = label.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
export function orderFilterWidth(labels: string[]): string {
  const longest = Math.max(0, ...labels.map(label => orderFilterLabel(label).length));
  // Reserve room for padding, the chevron, its gap, and borders as well as the label.
  return `clamp(110px, calc(${longest}ch + 60px), 320px)`;
}
