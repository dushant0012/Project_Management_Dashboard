import { ExternalLink, NotebookText } from "lucide-react";

export function TagSheetNote({ catalog, connected = false, loading = false, className = "mb-3 shrink-0", message }: {
  catalog?: { sheet_url?: string; tab_name: string } | null;
  className?: string;
  connected?: boolean;
  loading?: boolean;
  message?: string;
}) {
  return <div role="note" className={`flex items-start gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-dark-text2 ${className}`}>
    <NotebookText size={15} className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-300" />
    <p className="min-w-0 break-words"><span className="font-semibold">Note: </span>{message ?? (catalog?.sheet_url ? <>
      These tags are managed in Google Sheets.{" "}
      <a href={catalog.sheet_url} target="_blank" rel="noopener noreferrer" className="font-semibold text-indigo-700 underline underline-offset-2 hover:text-indigo-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 dark:text-indigo-300 dark:hover:text-indigo-200">
        Open {catalog.tab_name || "Tags"} <ExternalLink size={12} className="inline-block align-middle" />
      </a>
    </> : loading ? "Loading the Google Sheets tag tab link…" : connected ? "The Google Sheets tag tab link is currently unavailable." : "These tags are saved in this panel. No Google Sheets tag tab is connected.")}</p>
  </div>;
}
