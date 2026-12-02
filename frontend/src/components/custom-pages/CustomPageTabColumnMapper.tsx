import React from "react";
import { Plus, Search, Trash2 } from "lucide-react";

export type PageTabDraft = { id: string; label: string; columns: string[] };

type Props = {
  sourceLabel: string;
  tabs: PageTabDraft[];
  columns: string[];
  sharedKey?: string;
  allowReuse: boolean;
  overviewLabel: string;
  search: string;
  onSearchChange: (value: string) => void;
  onTabsChange: (tabs: PageTabDraft[]) => void;
};

export const CustomPageTabColumnMapper: React.FC<Props> = ({
  sourceLabel,
  tabs,
  columns,
  sharedKey,
  allowReuse,
  overviewLabel,
  search,
  onSearchChange,
  onTabsChange,
}) => {
  const shownColumns = columns.filter(
    (column) =>
      column !== sharedKey &&
      (!search.trim() ||
        column.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  );
  const updateTab = (
    tabId: string,
    update: (tab: PageTabDraft) => PageTabDraft
  ) => onTabsChange(tabs.map((tab) => (tab.id === tabId ? update(tab) : tab)));
  const addTab = () =>
    onTabsChange([
      ...tabs,
      {
        id: `tab-${Date.now().toString(36)}`,
        label: `Tab ${tabs.length + 1}`,
        columns: [],
      },
    ]);

  return (
    <section className="scroll-mt-4 rounded-2xl border border-dark-border/80 bg-dark-bg2 p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-xs font-bold text-dark-text">
            Arrange {sourceLabel} data
          </h3>
          <p className="mt-0.5 text-[10px] leading-4 text-dark-text3">
            Choose which source columns appear in each tab. Add tabs when the
            page needs another view of the same data.
          </p>
        </div>
        <button
          type="button"
          onClick={addTab}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[11px] font-semibold text-dark-text2 shadow-xs hover:bg-dark-bg hover:text-dark-text"
        >
          <Plus size={12} />
          New tab
        </button>
      </div>
      <label className="relative mt-3 block">
        <Search
          size={13}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3"
        />
        <input
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Find a source column"
          className="h-8.5 w-full rounded-lg border border-dark-border bg-dark-bg2 pl-8 pr-3 text-xs text-dark-text placeholder-dark-text3 transition-colors focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
        />
      </label>
      <div className="mt-3.5 space-y-3">
        {tabs.map((tab, tabIndex) => {
          const assignedElsewhere = new Set(
            tabs
              .filter((item) => item.id !== tab.id)
              .flatMap((item) => item.columns)
          );
          const available = shownColumns.filter(
            (column) => allowReuse || !assignedElsewhere.has(column)
          );
          return (
            <div
              key={tab.id}
              className="rounded-xl border border-dark-border/90 bg-dark-bg/50 p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={tabIndex === 0 ? overviewLabel : tab.label}
                  disabled={tabIndex === 0}
                  onChange={(event) =>
                    updateTab(tab.id, (current) => ({
                      ...current,
                      label: event.target.value,
                    }))
                  }
                  className="h-8.5 min-w-40 flex-1 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-xs font-medium text-dark-text placeholder-dark-text3 disabled:cursor-not-allowed disabled:bg-dark-bg3 disabled:text-dark-text3"
                  aria-label={`Tab ${tabIndex + 1} name`}
                />
                <span className="rounded-md bg-indigo-50 dark:bg-indigo-500/10 px-2 py-1 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300 ring-1 ring-indigo-100 dark:ring-indigo-500/20">
                  {tab.columns.length} columns
                </span>
                <button
                  type="button"
                  onClick={() =>
                    updateTab(tab.id, (current) => ({
                      ...current,
                      columns: available,
                    }))
                  }
                  className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg2 px-2.5 text-[10px] font-semibold text-dark-text2 hover:bg-dark-bg"
                >
                  Select all
                </button>
                <button
                  type="button"
                  disabled={!tab.columns.length}
                  onClick={() =>
                    updateTab(tab.id, (current) => ({
                      ...current,
                      columns: [],
                    }))
                  }
                  className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg2 px-2.5 text-[10px] font-semibold text-dark-text2 hover:bg-dark-bg disabled:opacity-40"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={tabIndex === 0}
                  onClick={() =>
                    onTabsChange(tabs.filter((item) => item.id !== tab.id))
                  }
                  className="grid h-8 w-8 place-items-center rounded-lg border border-dark-border bg-dark-bg2 text-dark-text3 transition-colors hover:border-red-200 dark:hover:border-red-500/30 hover:bg-red-50 dark:hover:bg-red-500/10 hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-30"
                  title="Remove tab"
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <div className="mt-3 grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                {sharedKey && (
                  <label className="flex cursor-not-allowed items-center gap-2 rounded-lg border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50/60 dark:bg-indigo-500/10 px-2.5 py-1.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                    <input
                      type="checkbox"
                      checked
                      readOnly
                      disabled
                      className="accent-indigo-600"
                    />
                    <span className="truncate">{sharedKey}</span>
                    <span className="ml-auto text-[8px] uppercase tracking-wider text-indigo-500">
                      Always
                    </span>
                  </label>
                )}
                {shownColumns.map((column) => {
                  const selected = tab.columns.includes(column);
                  const unavailable =
                    !allowReuse && assignedElsewhere.has(column);
                  return (
                    <label
                      key={column}
                      className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[10px] font-semibold transition-colors ${
                        unavailable
                          ? "cursor-not-allowed border-dark-border bg-dark-bg3 text-dark-text3 opacity-60"
                          : selected
                          ? "cursor-pointer border-indigo-500/50 bg-indigo-50/60 dark:bg-indigo-500/10 text-indigo-900 dark:text-indigo-200 ring-1 ring-indigo-500/10"
                          : "cursor-pointer border-dark-border bg-dark-bg2 text-dark-text2 hover:border-indigo-200 dark:hover:border-indigo-500/30 hover:bg-dark-bg"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={unavailable}
                        onChange={(event) =>
                          updateTab(tab.id, (current) => ({
                            ...current,
                            columns: event.target.checked
                              ? [...current.columns, column]
                              : current.columns.filter((name) => name !== column),
                          }))
                        }
                        className="accent-indigo-600"
                      />
                      <span className="truncate" title={column}>
                        {column}
                      </span>
                      {unavailable && (
                        <span className="ml-auto text-[8px] text-dark-text3">
                          Other tab
                        </span>
                      )}
                    </label>
                  );
                })}
                {!shownColumns.length && (
                  <span className="col-span-full px-2 py-5 text-center text-[10px] text-dark-text3">
                    No source columns match this search.
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
