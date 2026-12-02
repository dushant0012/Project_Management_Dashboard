import React, { Component, ErrorInfo, ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { isChunkLoadError, recoverFromChunkError } from "../lib/chunkRecovery";
import { PageLoadError } from "./ui/PageLoader";

/* Two different failures used to land here and get the same red stack trace:
 * a real bug in a page, and a tab whose build was replaced under it. The second
 * is not a crash — the user did nothing wrong and there is nothing to debug, so
 * it recovers itself and, if it cannot, says so in plain language. */
export class ErrorBoundary extends Component<
  { children: ReactNode; name?: string },
  { hasError: boolean; error: Error | null; stale: boolean }
> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: null, stale: false };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error, stale: isChunkLoadError(error) };
  }
  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    if (isChunkLoadError(error)) {
      // Returns false when the one allowed reload is already spent, in which
      // case the render below explains instead of cycling.
      recoverFromChunkError();
      return;
    }
    console.error("ErrorBoundary caught an error", error, errorInfo);
  }
  render() {
    if (this.state.hasError && this.state.stale) {
      return <div role="alert" className="flex min-h-[220px] w-full flex-col items-center justify-center gap-3 px-4 py-6 text-center">
        <span aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-md border border-amber-400/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"><RefreshCw size={19} className="" /></span>
        <div className="max-w-md">
          <h2 className="text-sm font-semibold text-dark-text">Updating application…</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-dark-text2">A newer version of the dashboard was released while this tab was open. Reload to continue — your work in other tabs is unaffected.</p>
        </div>
        <button type="button" onClick={() => window.location.reload()} className="inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dark-border2 bg-dark-bg2 px-3 py-1.5 text-xs font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent motion-reduce:transition-none"><RefreshCw size={13} aria-hidden="true" />Reload now</button>
      </div>;
    }
    if (this.state.hasError) {
      const error = this.state.error;
      return <div className="flex w-full flex-col items-center">
        <PageLoadError name={this.props.name || "page"} message={error?.message || "An unexpected error occurred."} onRetry={() => window.location.reload()} className="!h-auto" />
        {error && <details className="mb-6 w-full max-w-2xl rounded-md border border-dark-border bg-dark-bg2 px-4 py-3 text-left text-xs text-dark-text2">
          <summary className="cursor-pointer font-semibold text-dark-text focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">Details</summary>
          <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">{error.stack || error.message}</pre>
        </details>}
      </div>;
    }
    return this.props.children;
  }
}
