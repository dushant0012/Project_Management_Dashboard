import type { ComponentProps } from "react";
import { useDialogAppearance } from "../ui/DialogAppearance";
import { InventorySelect } from "./InventorySelect";

// Connected order/return windows keep their existing controls outside Inventory.
export function InventoryContextSelect(props: ComponentProps<typeof InventorySelect>) {
  return useDialogAppearance() === "inventory" ? <InventorySelect {...props} /> : <select {...props} />;
}
