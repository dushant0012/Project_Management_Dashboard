import { createContext, useContext } from "react";
import { Navigate } from "react-router-dom";
import { customPagePath, customPageSection, type CustomPageNavigationItem, type CustomPageSection } from "../../lib/customPageSections";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";

export const CustomPageNavigationContext = createContext<{ pages: readonly CustomPageNavigationItem[]; loading: boolean } | null>(null);

/** Reuse Layout's authorized list, including when a section has only custom tabs. */
export function WorkspaceLandingRedirect({ section, defaultPath }: { section: CustomPageSection; defaultPath?: string }) {
  const { pages, loading } = useContext(CustomPageNavigationContext) || { pages: [], loading: false };
  if (defaultPath) return <Navigate to={defaultPath} replace />;
  if (loading) return <PageLoadingBoundary name="templates" loading>{null}</PageLoadingBoundary>;
  const page = pages.find(item => customPageSection(item) === section);
  return <Navigate to={page ? customPagePath(page) : "/no-access"} replace />;
}
