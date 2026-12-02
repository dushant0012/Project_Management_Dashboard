import { useState } from "react";
import HealthDashboard from "../components/ops_health/HealthDashboard";
import { ChoiceMenu } from "../components/task_management/ui";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import type { OpsHealthKind } from "../types/opsHealth";

/**
 * Orders › Order Shipping Health: the shipping bot's sheet (Grok Shipping Bot) in the shared audit layout.
 * Each tab of the sheet (Requests, Exceptions, Vendor Checks, Vendors, Run Log, Ignore List) is a sub-tab showing its rows with every column. Each is its own page linked to the Audit Template.
 * "Example data" shows made-up rows through the same rules (the original dashboard's Preview: problems / all good),
 * which is handy while the sheet is still empty.
 */
type Source = "sheet" | "problems" | "good";
const LABEL: Record<Source, string> = { sheet: "Live sheet", problems: "Example: problems", good: "Example: all good" };
const TABS: { key: string; label: string; kind: OpsHealthKind; title: string }[] = [
  { key: "requests", label: "Requests", kind: "order-shipping-requests", title: "Requests" },
  { key: "exceptions", label: "Exceptions", kind: "order-shipping-exceptions", title: "Exceptions" },
  { key: "vchecks", label: "Vendor Checks", kind: "order-shipping-vchecks", title: "Vendor Checks" },
  { key: "vendors", label: "Vendors", kind: "order-shipping-vendors", title: "Vendors" },
  { key: "runs", label: "Run Log", kind: "order-shipping-runs", title: "Run Log" },
  { key: "ignore", label: "Ignore List", kind: "order-shipping-ignore", title: "Ignore List" },
];
const FACETS = ["Store", "Type", "Owner"];

export default function OrderShippingHealthPage() {
  const [source, setSource] = useState<Source>("sheet");
  const [tabKey, setTabKey] = useState("requests");
  const tab = TABS.find(item => item.key === tabKey) ?? TABS[0];
  const inPanel = useWorkspaceSubtabs(TABS.map(({ key, label }) => ({ key, label })), tab.key, setTabKey);
  return <>
    {!inPanel && <nav aria-label="Sheet tabs" className="flex flex-wrap gap-2 border-b border-dark-border px-4 pt-2">
      {TABS.map(item => <button key={item.key} type="button" onClick={() => setTabKey(item.key)} aria-current={tab.key === item.key ? "page" : undefined}
        className={`-mb-px inline-flex min-h-10 cursor-pointer items-center border-b-2 px-3 text-xs font-medium ${tab.key === item.key ? "border-dark-accent text-dark-accent" : "border-transparent text-dark-text2 hover:text-dark-text"}`}>{item.label}</button>)}
    </nav>}
    <HealthDashboard key={tab.kind} kind={tab.kind} dataKind={source === "sheet" ? undefined : `${tab.kind}-example-${source}`}
      skeletonKey="order_shipping_health" title={tab.title} sheetName="Grok Shipping Bot sheet" facets={FACETS} categoriesInPanel={false} sheetEdit={source === "sheet"}
      headerActions={<ChoiceMenu label="Data" value={source} options={["sheet", "problems", "good"] as Source[]} onPick={setSource}
        render={value => <span className="tm-srcopt">{LABEL[value]}</span>} />} />
  </>;
}
