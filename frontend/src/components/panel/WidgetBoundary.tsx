import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

/* A panel is a registry of independent widgets, so a fault in one of them must
   not blank the other nine. The page-level boundary is still there as a
   backstop; this one keeps the blast radius to a single card and offers the
   fix that actually works — resetting that widget's saved settings, which is
   what stale persisted state usually needs. */
export class WidgetBoundary extends Component<
  { label: string; onReset: () => void; children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[panel] widget "${this.props.label}" failed`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="rounded-lg border border-amber-500/40 bg-amber-500/[0.07] p-2.5">
        <div className="flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          <p className="text-[10.5px] font-bold text-dark-text">This one couldn’t load</p>
        </div>
        <p className="mt-1 text-[9.5px] leading-relaxed text-dark-text3">
          Its saved settings don’t match what it expects. Resetting usually fixes it — the rest of your
          panel is unaffected.
        </p>
        <button
          onClick={() => {
            this.setState({ error: null });
            this.props.onReset();
          }}
          className="mt-2 inline-flex items-center gap-1 rounded-md border border-dark-border2 px-2 py-1 text-[9.5px] font-bold text-dark-text2 transition-colors hover:border-dark-accent hover:text-dark-accent"
        >
          <RotateCcw className="h-3 w-3" /> Reset this widget
        </button>
      </div>
    );
  }
}
