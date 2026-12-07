import type { ReactNode } from "react";
import { formatDateTime } from "./format";

interface Props {
  title: string;
  description?: string;
  lastSyncedAt?: string | null;
  actions?: ReactNode;
  /** Sits right after the title (the gold check for an official template). */
  badge?: ReactNode;
}

/** Top of every v2 page: title, one-line purpose, freshness of the data, page actions. */
export function PageHeader({ title, description, lastSyncedAt, actions, badge }: Props) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      {/* The text may shrink to make room, so a long one-line purpose never pushes the buttons onto their own row. */}
      <div className="min-w-0 flex-1 basis-80">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-dark-text">{title}{badge}</h1>
        {(description || lastSyncedAt) && (
          // Colour sits on the inner span: the old dashboard's CSS boxes any "h1 + p.text-dark-text3".
          <p className="mt-1 text-[15px]">
            <span className="text-dark-text3">
              {description}
              {description && lastSyncedAt && <span className="mx-1.5">·</span>}
              {lastSyncedAt && <span>Data updated {formatDateTime(lastSyncedAt)}</span>}
            </span>
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}
