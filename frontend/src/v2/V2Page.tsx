import { Suspense } from "react";
import { Navigate, useParams } from "react-router-dom";
import { useV2Access } from "./access/useV2Access";
import { V2_PAGES } from "./pages/registry";

/** Route element for /v2/:slug. Who may open it comes from the Access page, checked again on the server. */
export default function V2Page() {
  const { slug } = useParams();
  const access = useV2Access();
  const page = V2_PAGES.find((p) => p.slug === slug);
  if (!page) return <Navigate to="/" replace />;
  if (!access.ready) return <div className="p-6 text-[15px] text-dark-text3">Loading…</div>;
  if (!access.canOpen(page.slug)) return <Navigate to="/no-access" replace />;
  return (
    <div key={page.slug}>
      <Suspense fallback={<div className="p-6 text-[15px] text-dark-text3">Loading…</div>}>{page.render(access.canEdit(page.slug))}</Suspense>
    </div>
  );
}
