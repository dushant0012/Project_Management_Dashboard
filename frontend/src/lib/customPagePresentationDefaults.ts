import type { ChartSpec } from "../components/custom-pages/KlaviyoTemplateCharts";

type SourceColumn = { name: string; type?: string };

export type SmartTemplateProfile = {
  primaryColumn: string;
  imageColumn: string;
  dateColumn: string;
  pinnedColumns: string[];
  filterColumns: string[];
  numericColumns: string[];
  numericColumnTypes: Record<string, string>;
};

const identityNames = [
  "Name", "Title", "Style Number", "Collection", "Campaign", "Message", "Task",
  "Order Number", "Order #", "Ticket", "Ticket ID", "SKU", "ID",
];
const imageNames = ["Image", "Thumbnail", "Photo", "Picture", "Preview", "Media"];
const dateNames = ["Updated At", "Created At", "Date", "Timestamp", "Sent Date", "Synced At"];
const filterNames = [
  "Status", "Type", "Category", "Store", "Channel", "Source", "Priority", "Owner",
  "Assignee", "Department", "Carrier", "Vendor", "Brand",
];

const normalized = (value: string) => value.trim().toLocaleLowerCase();
const exactPreferred = (columns: SourceColumn[], names: string[]) => names
  .map(name => columns.find(column => normalized(column.name) === normalized(name))?.name)
  .find(Boolean) || "";

/**
 * Produces conservative presentation defaults from a source schema. The
 * result never changes the source projection; users can still override every
 * inferred pin, filter, tab, and visible column in Customize view.
 */
export function smartTemplateProfile(columns: SourceColumn[]): SmartTemplateProfile {
  const usable = columns.filter(column => column.name && !column.name.startsWith("_"));
  const primaryColumn = exactPreferred(usable, identityNames)
    || usable.find(column => /(?:^|\s)(?:name|title|number|code|key|id)(?:$|\s)/i.test(column.name))?.name
    || usable.find(column => !["image", "video", "json"].includes(normalized(column.type || "")))?.name
    || usable[0]?.name
    || "";
  const imageColumn = exactPreferred(usable, imageNames)
    || usable.find(column => ["image", "video"].includes(normalized(column.type || "")))?.name
    || usable.find(column => /image|photo|thumbnail|picture|preview|media/i.test(column.name))?.name
    || "";
  const dateColumn = exactPreferred(usable, dateNames)
    || usable.find(column => ["date", "datetime"].includes(normalized(column.type || "")))?.name
    || "";
  const numericColumnTypes = Object.fromEntries(usable.map(column => [column.name, normalized(column.type || "")])) as Record<string, string>;
  const numericColumns = usable
    .filter(column => ["number", "integer", "currency", "percentage"].includes(normalized(column.type || "")))
    .filter(column => preferredMetrics.some(candidate => normalized(candidate) === normalized(column.name))
      || !/(?:^|\s)(?:id|number|code|sku|zip|phone)(?:$|\s)/i.test(column.name))
    .map(column => column.name)
    .sort((left, right) => {
      const rank = (name: string) => {
        const index = preferredMetrics.findIndex(candidate => normalized(candidate) === normalized(name));
        if (index >= 0) return index;
        return /(?:^|\s)(?:id|number|code|sku|zip|phone)(?:$|\s)/i.test(name) ? preferredMetrics.length + 100 : preferredMetrics.length;
      };
      return rank(left) - rank(right);
    });
  const namedFilters = filterNames
    .map(name => usable.find(column => normalized(column.name) === normalized(name))?.name)
    .filter((name): name is string => Boolean(name));
  const typedFilters = usable
    .filter(column => ["dropdown", "boolean"].includes(normalized(column.type || "")))
    .map(column => column.name);
  const pinnedColumns = Array.from(new Set([primaryColumn, imageColumn].filter(Boolean))).slice(0, 2);
  const filterColumns = Array.from(new Set([...namedFilters, ...typedFilters])).slice(0, 3);
  return { primaryColumn, imageColumn, dateColumn, pinnedColumns, filterColumns, numericColumns, numericColumnTypes };
}

const preferredMetrics = [
  "Revenue", "Spend", "Purchase Amt", "Purchase Value", "Order Value", "Orders", "Purchases",
  "Delivered", "Clicks", "Impressions", "Views", "Sold", "Retail Sold", "Open Rate", "Click Rate",
  "ROAS", "CTR", "CPC", "CPA", "Stock",
];
const preferredGroups = ["Campaign", "Sent Date", "Date", "Created At", "Timestamp", "Message", "Style Number", "Collection", "Source", "Status", "Type"];

export function adaptiveChartSpecs(columns: SourceColumn[]): ChartSpec[] {
  const usable = columns.filter(column => column.name && !column.name.startsWith("_"));
  const numeric = usable.filter(column => ["number", "integer", "currency", "percentage"].includes(String(column.type || "").toLocaleLowerCase()));
  const rankedMetrics = [...numeric].sort((left, right) => {
    const rank = (name: string) => { const index = preferredMetrics.findIndex(candidate => candidate.toLocaleLowerCase() === name.toLocaleLowerCase()); return index < 0 ? preferredMetrics.length : index; };
    return rank(left.name) - rank(right.name);
  });
  const x = preferredGroups
    .map(name => usable.find(column => column.name.toLocaleLowerCase() === name.toLocaleLowerCase())?.name)
    .find(Boolean) || usable.find(column => column.type !== "number")?.name || usable[0]?.name || "";
  const names = rankedMetrics.map(column => column.name);
  const pairs = [[names[0], names[1]], [names[2] || names[1], names[3] || names[0]]]
    .map(pair => pair.filter((name, index) => Boolean(name) && pair.indexOf(name) === index) as string[])
    .filter(pair => pair.length);
  return pairs.map((y, index) => ({
    title: `${y.join(" & ")} by ${x}`,
    x,
    y,
  })).slice(0, 2);
}
