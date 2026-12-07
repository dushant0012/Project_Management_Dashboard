/**
 * What the signed-in person may open in the new dashboards. The server
 * enforces it on every request; this is what the sidebar, the pages and their
 * tabs use to show only what's allowed.
 */
import { useMemo } from "react";
import { useGetMeQuery } from "../api/v2Api";
import { V2_MENU } from "../pages/menu";

export function useV2Access() {
  const { data, isLoading, isError } = useGetMeQuery(undefined, { refetchOnFocus: true });
  return useMemo(() => {
    const admin = Boolean(data?.admin);
    const grant = (slug: string) => data?.pages?.[slug];
    const canOpen = (slug: string) => {
      // The sample page goes with Products access, as on the server (router.ACCESS_AS).
      const item = V2_MENU.find((m) => m.slug === (slug === "template" ? "products" : slug));
      if (!data || !item || data.blocked?.includes(slug)) return false;
      return admin || (!item.adminOnly && Boolean(grant(slug)));
    };
    return {
      ready: !isLoading,
      failed: isError,
      admin,
      canOpen,
      canEdit: (slug: string) => admin || grant(slug)?.level === "edit",
      hiddenTabs: (slug: string) => (admin ? [] : grant(slug)?.hidden_tabs ?? []),
      menu: V2_MENU.filter((m) => canOpen(m.slug)),
    };
  }, [data, isLoading, isError]);
}
