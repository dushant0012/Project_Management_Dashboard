import { lazy, Suspense, type ComponentType, type ReactNode } from "react";

/** Named exports cannot be passed to `React.lazy` directly. */
export function lazyNamed<P = Record<string, never>>(
  loader: () => Promise<Record<string, unknown>>,
  exportName: string,
) {
  return lazy(async () => {
    const module = await loader();
    const component = module[exportName];
    if (!component) throw new Error(`The ${exportName} section is unavailable in this build.`);
    return { default: component as ComponentType<P> };
  });
}

/**
 * Keeps a lazy section from suspending the whole route. The route boundary
 * would otherwise replace the page the user is already looking at.
 */
export function LazyPane({ children, label = "section" }: { children: ReactNode; label?: string }) {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4" role="status" aria-live="polite">
          <div className="mb-3 h-3 w-32 rounded bg-dark-bg3" />
          <div className="h-24 rounded bg-dark-bg3/70" />
          <span className="sr-only">Loading {label}</span>
        </div>
      }
    >
      {children}
    </Suspense>
  );
}
