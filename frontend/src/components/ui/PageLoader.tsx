import { AlertCircle, RefreshCw } from "lucide-react";
import { type SkeletonVariant } from "./PageSkeleton";
import { DashboardSkeleton } from "./dashboardSkeletonRegistry";

interface PageLoaderProps {
  name?: string;
  variant?: SkeletonVariant | "spinner";
  className?: string;
  skeletonKey?: string;
}

export default function PageLoader({ name = "dashboard", skeletonKey, className = "" }: PageLoaderProps) {
  return <DashboardSkeleton name={name} skeletonKey={skeletonKey} className={className} />;
}

export function PageLoadError({ name = "dashboard", message, onRetry, retrying = false, className = "" }: {
  name?: string;
  message?: string;
  onRetry: () => void;
  retrying?: boolean;
  className?: string;
}) {
  return <div role="alert" aria-busy={retrying} className={`flex h-full min-h-[220px] w-full flex-col items-center justify-center gap-3 px-4 py-6 text-center ${className}`}>
    <span aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-md border border-amber-400/30 bg-amber-500/10 text-amber-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] dark:text-amber-300 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"><AlertCircle size={19} /></span>
    <div className="max-w-md"><h2 className="text-sm font-semibold text-dark-text">Could not load {name}</h2><p className="mt-1.5 break-words text-xs leading-relaxed text-dark-text2">{message || "Please check the connection and try again."}</p></div>
    <button type="button" onClick={onRetry} disabled={retrying} aria-busy={retrying} className="inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dark-border2 bg-dark-bg2 px-3 py-1.5 text-xs font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none"><RefreshCw size={13} aria-hidden="true" />{retrying ? "Retrying…" : "Retry"}</button>
  </div>;
}
