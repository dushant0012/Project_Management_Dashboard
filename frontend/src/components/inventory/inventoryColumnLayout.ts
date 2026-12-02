import type { InventoryTableConfig } from "./InventoryTable";

export function setInventoryColumnDeleted(config: InventoryTableConfig, id: string, deleted: boolean): InventoryTableConfig {
  return {
    ...config,
    deleted: deleted ? [...new Set([...(config.deleted || []), id])] : (config.deleted || []).filter(value => value !== id),
    hidden: (config.hidden || []).filter(value => value !== id),
  };
}

export function resetInventoryColumnLayout(config: InventoryTableConfig): InventoryTableConfig {
  return { ...config, hidden: [], deleted: [], order: [], widths: {}, pinned: undefined };
}
