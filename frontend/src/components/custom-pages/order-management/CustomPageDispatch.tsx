import { lazy, Suspense, useContext, useEffect, useState, type ReactNode } from "react";
import { Navigate, useParams } from "react-router-dom";
import { api } from "../../../lib/api";
import { retiredCustomPageReplacement } from "../../../lib/customPageSections";
import { CollectionSkeleton } from "../../../pages/skeletons/OperationsSkeletons";
import { CustomPageNavigationContext } from "../CustomPageNavigation";

const DispatchBoardPage = lazy(() => import("../../../pages/DispatchBoardPage"));
const ShippingTemplateView = lazy(() => import("../ShippingTemplateView").then(module => ({ default: module.ShippingTemplateView })));
export const CUSTOM_PAGE_CONFIGURATION_CHANGED = "custom-page:configuration-changed";

interface Props {
  pageId?: string;
  children: ReactNode;
}

/** Resolve metadata first so managed pages never run the generic data parser. */
export function CustomPageDispatch({ pageId, children }: Props) {
  const navigation = useContext(CustomPageNavigationContext);
  const params = useParams<{ id: string }>();
  const id = pageId || params.id;
  const [resolved, setResolved] = useState<{ id: string; dispatch: boolean; shipping: boolean; title: string } | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const changed = () => setAttempt(value => value + 1);
    window.addEventListener(CUSTOM_PAGE_CONFIGURATION_CHANGED, changed);
    return () => window.removeEventListener(CUSTOM_PAGE_CONFIGURATION_CHANGED, changed);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError("");
    if (!id) { setError("No custom page was selected."); return; }
    if (navigation?.loading) return;
    const pagesRequest = navigation ? Promise.resolve(navigation.pages) : api.customPages.list();
    void pagesRequest.then(pages => {
      if (cancelled) return;
      const page = pages.find(item => item.id === id);
      if (!page) { setError("This page is unavailable or you do not have access."); return; }
      const source = page.data_source_id || page.template_type;
      setResolved({ id, dispatch: source === "dispatch", shipping: source === "shipping" && page.template_type === "shipping", title: page.title });
    }).catch(reason => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "The page could not be opened.");
    });
    return () => { cancelled = true; };
  }, [id, attempt, navigation]);

  const replacement = retiredCustomPageReplacement(id);
  if (replacement) return <Navigate to={replacement} replace />;
  if (error) return <div role="alert" className="p-6 text-sm text-dark-text"><p>{error}</p><button className="btn-secondary mt-3" onClick={() => setAttempt(value => value + 1)}>Try again</button></div>;
  // Same full-page skeleton as Products / W List while the page resolves; no "Opening…" text.
  const pending = <CollectionSkeleton name="Custom page" />;
  if (!resolved || resolved.id !== id) return pending;
  if (resolved.shipping) return <Suspense fallback={pending}><ShippingTemplateView key={id} pageId={resolved.id} title={resolved.title} /></Suspense>;
  if (!resolved.dispatch) return <>{children}</>;
  return <Suspense fallback={pending}><DispatchBoardPage key={id} pageId={id} /></Suspense>;
}
