import React, { useState } from "react";
import {
  BarChart3,
  Check,
  ChevronRight,
  ClipboardList,
  Database,
  FileSpreadsheet,
  FileText,
  Info,
  Layers,
  LayoutGrid,
  Mail,
  Megaphone,
  Package,
  PackageCheck,
  RefreshCw,
  PackageX,
  Search,
  Sheet,
  ShieldCheck,
  Truck,
  Users,
} from "lucide-react";
import type { CustomPageTemplateDefinition, CustomPageTemplateType } from "../../lib/customPageTemplates";
import type { CustomPageDataSourceOption } from "../../lib/customPageDataSources";

type Props = {
  dataSources: CustomPageDataSourceOption[];
  templates: CustomPageTemplateDefinition[];
  selectedSourceId: string;
  selectedTemplateId: CustomPageTemplateType;
  loading?: boolean;
  sourceDetails?: React.ReactNode;
  onSelectSource: (id: string) => void;
  onSelectTemplate: (id: CustomPageTemplateType) => void;
};

const OptionIcon = ({ id, size = 16, color }: { id: string; size?: number; color?: string }) => {
  switch (id) {
    case "inventory_update":
      return <RefreshCw size={size} color={color} />;
    case "products":
    case "inventory":
      return <Package size={size} color={color} />;
    case "klaviyo":
      return <Mail size={size} color={color} />;
    case "audit":
      return <ShieldCheck size={size} color={color} />;
    case "ads":
      return <Megaphone size={size} color={color} />;
    case "shipping":
      return <Truck size={size} color={color} />;
    case "workfolio":
      return <Users size={size} color={color} />;
    case "listing":
      return <FileText size={size} color={color} />;
    case "oos":
      return <PackageX size={size} color={color} />;
    case "order":
    case "dispatch":
      return <PackageCheck size={size} color={color} />;
    case "sop":
      return <ClipboardList size={size} color={color} />;
    case "collection":
      return <LayoutGrid size={size} color={color} />;
    case "manual":
      return <FileSpreadsheet size={size} color={color} />;
    case "custom":
      return <LayoutGrid size={size} color={color} />;
    default:
      return <Database size={size} color={color} />;
  }
};

/**
 * Lightweight wireframe preview of template layouts matching the modern SaaS design.
 */
const TemplateSkeletonPreview: React.FC<{
  templateId: CustomPageTemplateType;
  selected: boolean;
}> = ({ templateId, selected }) => {
  return (
    <div
      className={`relative flex h-[76px] flex-col justify-between rounded-lg border p-2.5 transition-colors ${
        selected
          ? "border-[#5145F5]/40 bg-[#F0EEFF]/60 dark:bg-indigo-500/15"
          : "border-dark-border bg-gradient-to-b from-dark-bg3 to-dark-bg2"
      }`}
      aria-hidden="true"
    >
      {/* Top bar with mini icon, mini title bar, and selected check badge */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="grid h-5 w-5 place-items-center rounded bg-dark-bg2 text-[#5145F5] dark:text-indigo-400 shadow-xs ring-1 ring-dark-border">
            <OptionIcon id={templateId} size={11} />
          </span>
          <span className="h-1.5 w-9 rounded-full bg-dark-bg3" />
        </div>
        {selected && (
          <span className="grid h-4.5 w-4.5 place-items-center rounded-full bg-[#5145F5] text-white shadow-xs">
            <Check size={10} strokeWidth={3} />
          </span>
        )}
      </div>

      {/* Grid of mini data columns / table cells */}
      <div className="grid grid-cols-3 gap-1">
        <div className="h-2.5 rounded bg-dark-bg3/80" />
        <div className="h-2.5 rounded bg-dark-bg3/60" />
        <div className="h-2.5 rounded bg-dark-bg3/80" />
        <div className="h-2.5 rounded bg-dark-bg3/60" />
        <div className="h-2.5 rounded bg-dark-bg3/80" />
        <div className="h-2.5 rounded bg-dark-bg3/60" />
      </div>
    </div>
  );
};

export const CustomPageSourceTemplatePicker: React.FC<Props> = ({
  dataSources,
  templates,
  selectedSourceId,
  selectedTemplateId,
  loading,
  sourceDetails,
  onSelectSource,
  onSelectTemplate,
}) => {
  const [query, setQuery] = useState("");
  const visibleSources = dataSources.filter(
    (option) =>
      !query.trim() ||
      `${option.label} ${option.description}`.toLowerCase().includes(query.trim().toLowerCase())
  );

  return (
    <div className="space-y-4">
      {/* 2. Choose the data source */}
      <section
        id="builder-data-source-picker"
        data-builder-step="2"
        className="scroll-mt-4 rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-xs sm:p-5"
      >
        <div className="mb-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#F0EEFF] dark:bg-indigo-500/15 text-[11px] font-bold text-[#5145F5] dark:text-indigo-400">
              2
            </span>
            <div>
              <h3 className="text-xs font-bold text-dark-text">Choose the data source</h3>
              <p className="mt-0.5 text-[10px] text-dark-text3">
                Select which data you want to use for this page.
              </p>
            </div>
          </div>
          <label className="relative block w-full sm:w-60">
            <Search
              size={13}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3"
            />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search data source..."
              className="h-9 w-full rounded-xl border border-dark-border bg-dark-bg2 pl-8 pr-3 text-xs text-dark-text placeholder-dark-text3 transition-colors focus:border-[#5145F5] focus:outline-none focus:ring-1 focus:ring-[#5145F5]"
              aria-label="Search data sources"
            />
          </label>
        </div>

        <div
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4"
          aria-busy={loading}
        >
          {visibleSources.map((option) => {
            const selected = selectedSourceId === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                disabled={loading}
                onClick={() => onSelectSource(option.id)}
                className={`group relative flex min-h-[68px] items-center gap-3 rounded-xl border p-3 text-left transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5145F5] ${
                  selected
                    ? "border-[#5145F5] bg-[#F0EEFF]/50 dark:bg-indigo-500/15 shadow-xs ring-1 ring-[#5145F5]/20"
                    : "border-dark-border bg-dark-bg2 hover:border-[#5145F5]/30 hover:bg-dark-bg3"
                }`}
              >
                <span
                  className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg transition-colors ${
                    selected
                      ? "bg-[#5145F5] text-white shadow-xs"
                      : "bg-[#F0EEFF] dark:bg-indigo-500/15 text-[#5145F5] dark:text-indigo-400 group-hover:bg-[#5145F5]/10"
                  }`}
                >
                  <OptionIcon id={option.id} size={17} color={selected ? "#FFFFFF" : undefined} />
                </span>
                <span className="min-w-0 flex-1 pr-5">
                  <span className="block truncate text-xs font-bold text-dark-text">
                    {option.label}
                  </span>
                  <span className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-dark-text3">
                    {option.description}
                  </span>
                </span>
                {selected ? (
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 grid h-5 w-5 place-items-center rounded-full bg-[#5145F5] text-white shadow-xs">
                    <Check size={11} strokeWidth={3} color="#FFFFFF" />
                  </span>
                ) : (
                  <ChevronRight
                    size={14}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-dark-text3 transition-transform group-hover:translate-x-0.5 group-hover:text-[#5145F5] dark:group-hover:text-indigo-400"
                  />
                )}
              </button>
            );
          })}
          {!visibleSources.length && (
            <div className="col-span-full rounded-xl border border-dashed border-dark-border px-4 py-6 text-center text-xs text-dark-text3">
              No data sources match “{query}”.
            </div>
          )}
        </div>
        {sourceDetails}
      </section>

      {/* 3. Choose the page template */}
      <section
        id="builder-page-template"
        data-builder-step="2"
        className="scroll-mt-4 rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-xs sm:p-5"
      >
        <div className="mb-3.5 flex items-center justify-between">
          <div className="flex items-start gap-3">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#F0EEFF] dark:bg-indigo-500/15 text-[11px] font-bold text-[#5145F5] dark:text-indigo-400">
              3
            </span>
            <div>
              <h3 className="text-xs font-bold text-dark-text">Choose the page template</h3>
              <p className="mt-0.5 text-[10px] text-dark-text3">
                Pick a template to quickly create your custom page.
              </p>
            </div>
          </div>
          <span className="hidden items-center gap-1.5 text-[11px] font-medium text-[#5145F5] dark:text-indigo-400 sm:inline-flex">
            <Info size={13} />
            <span>How data is presented?</span>
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          {templates.map((option) => {
            const selected = selectedTemplateId === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                disabled={loading}
                onClick={() => onSelectTemplate(option.id)}
                className={`group relative flex flex-col rounded-xl border p-2.5 text-left transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5145F5] ${
                  selected
                    ? "border-[#5145F5] bg-[#F0EEFF]/40 dark:bg-indigo-500/15 shadow-xs ring-1 ring-[#5145F5]/20"
                    : "border-dark-border bg-dark-bg2 hover:border-[#5145F5]/30 hover:bg-dark-bg3"
                }`}
              >
                {/* Visual skeleton preview matching reference image */}
                <TemplateSkeletonPreview
                  templateId={option.id}
                  selected={selected}
                />
                <div className="mt-2.5 px-0.5">
                  <span className="block truncate text-xs font-bold text-dark-text">
                    {option.label}
                  </span>
                  <span className="mt-0.5 block min-h-[26px] line-clamp-2 text-[10px] leading-snug text-dark-text3">
                    {option.capabilities.description}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
