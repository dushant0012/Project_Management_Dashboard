export type WholesaleOosColumnKey = "date" | "order" | "channel" | "items" | "status" | "decision" | "assignee";

export const WHOLESALE_OOS_COLUMNS: {
  key: WholesaleOosColumnKey;
  label: string;
  tone: "date" | "store" | "order" | "items" | "status" | "decision" | "owner";
  width: string;
}[] = [
  { key: "date", label: "Date sent", tone: "date", width: "w-[11%]" },
  { key: "channel", label: "Store", tone: "store", width: "w-[13%]" },
  { key: "order", label: "Order", tone: "order", width: "w-[16%]" },
  { key: "items", label: "OOS items", tone: "items", width: "w-[10%]" },
  { key: "status", label: "Status", tone: "status", width: "w-[13%]" },
  { key: "decision", label: "Decision", tone: "decision", width: "w-[19%]" },
  { key: "assignee", label: "Handled by", tone: "owner", width: "w-[18%]" },
];
