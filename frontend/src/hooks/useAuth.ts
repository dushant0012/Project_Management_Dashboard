import { useState, useEffect, useCallback, useRef } from "react";
import type { User, SectionAccess } from "../types";
import { api } from "../lib/api";
import { defaultPagePath } from "../lib/pageAccess";
import type { DashboardMenuItem } from "../lib/dashboardMenu";
import { subscribeAccessUpdates, type AccessVersions } from "../lib/accessUpdates";
import { cacheAuthUser, storeAuthSession } from "../lib/authStorage";

function getTokenExpiryMs(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(normalized.length + ((4 - normalized.length % 4) % 4), "=");
    const decoded = JSON.parse(atob(padded)) as { exp?: number };
    return decoded.exp ? decoded.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("tdo_user") || "null");
      return stored && Number.isInteger(stored.id) && typeof stored.email === "string" &&
        typeof stored.name === "string" && typeof stored.role === "string" ? stored as User : null;
    } catch { return null; }
  });
  const [sections, setSections] = useState<SectionAccess | null>(null); // null = not loaded yet
  const [loading, setLoading] = useState(true);
  const [identityVerified, setIdentityVerified] = useState(false);
  /* True when the identity check could not reach the server (not a 401 — a
     real 401 already signs the user out in api.ts). The app shows a Retry
     screen instead of treating a network blip as "no pages assigned". */
  const [identityUnreachable, setIdentityUnreachable] = useState(false);
  const sectionRequest = useRef(0);
  const sessionRequest = useRef(0);

  const loadSections = useCallback(async (attempt = 0): Promise<void> => {
    const requestId = attempt === 0 ? ++sectionRequest.current : sectionRequest.current;
    const token = localStorage.getItem("tdo_token");
    const isCurrent = () => requestId === sectionRequest.current && token === localStorage.getItem("tdo_token");
    if (!token) {
      setSections({});
      setIdentityVerified(false);
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const [s, identity] = await Promise.all([api.getMySections(), api.me()]);
      if (isCurrent()) {
        const freshUser = identity as User;
        const nextSections = s as SectionAccess;
        setSections(previous => JSON.stringify(previous) === JSON.stringify(nextSections) ? previous : nextSections);
        setUser(previous => JSON.stringify(previous) === JSON.stringify(freshUser) ? previous : freshUser);
        cacheAuthUser(freshUser);
        setIdentityVerified(true);
        setIdentityUnreachable(false);
      }
    } catch {
      if (!isCurrent()) return;
      /* ── A failed check is NOT "no access" ─────────────────────
         This used to set empty permissions and stop loading, so a single slow
         or failed request at startup routed everyone — admins included — to
         /no-access, and the URL stayed there after the next refresh succeeded.
         The token is still present (a 401 would have removed it), so this is a
         transient failure: keep loading and retry with backoff, then offer a
         Retry screen rather than a false denial. */
      // ~30s total: a backend restart (uvicorn reload) takes 12s+ to import, longer than the old ~9s window.
      if (attempt < 8) {
        await new Promise(resolve => setTimeout(resolve, Math.min(600 * 2 ** attempt, 5000)));
        if (isCurrent()) return loadSections(attempt + 1);
        return;
      }
      /* A background re-check that fails leaves an already verified session
         as it was (the server still enforces every request); only a session
         that was never verified gets the Retry screen. */
      setIdentityUnreachable(true);
    }
    if (isCurrent()) setLoading(false);
  }, []);

  useEffect(() => {
    const token = localStorage.getItem("tdo_token");
    if (token) {
      void loadSections();
    } else {
      setUser(null);
      setSections({});
      setIdentityVerified(false);
      setLoading(false);
    }
  }, [loadSections]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "tdo_token" && event.key !== null) return;
      sessionRequest.current += 1;
      sectionRequest.current += 1;
      const token = localStorage.getItem("tdo_token");
      setIdentityVerified(false);
      setUser(null);
      setSections(token ? null : {});
      setLoading(Boolean(token));
      if (token) void loadSections();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [loadSections]);

  useEffect(() => {
    if (!user) return;
    let refreshing = false;
    let lastFocusRefresh = Date.now();
    const refresh = (event?: Event) => {
      if (document.visibilityState !== "visible" || refreshing) return;
      // focus + visibilitychange fire on every click back into the window; re-reading
      // access at most once a minute stops the whole app reloading on each click.
      if (event?.type !== "tdo:access-updated") {
        if (Date.now() - lastFocusRefresh < 60_000) return;
        lastFocusRefresh = Date.now();
      }
      refreshing = true;
      void loadSections().finally(() => { refreshing = false; });
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("tdo:access-updated", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("tdo:access-updated", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [user, loadSections]);

  const login = async (email: string, password: string) => {
    const attempt = ++sessionRequest.current;
    const startingToken = localStorage.getItem("tdo_token");
    const res = (await api.login({ email, password })) as {
      access_token: string;
      user: User;
      department_id?: number | null;
      department_name?: string | null;
    };
    if (attempt !== sessionRequest.current || startingToken !== localStorage.getItem("tdo_token")) return;
    const userWithDept = {
      ...res.user,
      department_id: res.department_id ?? null,
      department_name: res.department_name ?? null,
    };
    storeAuthSession(res.access_token, userWithDept);
    sectionRequest.current += 1;
    setSections(null);
    setIdentityVerified(false);
    setLoading(true);
    setUser(userWithDept);
    // Leave the login button as soon as the session exists. Section loading
    // has its own screen; waiting here is what left Login spinning on "...".
    void loadSections();
  };

  const signup = async (email: string, name: string, password: string) => {
    const attempt = ++sessionRequest.current;
    const startingToken = localStorage.getItem("tdo_token");
    const res = (await api.signup({ email, name, password })) as { access_token: string; user: User };
    if (attempt !== sessionRequest.current || startingToken !== localStorage.getItem("tdo_token")) return;
    storeAuthSession(res.access_token, res.user);
    sectionRequest.current += 1;
    setSections(null);
    setIdentityVerified(false);
    setLoading(true);
    setUser(res.user);
    await loadSections();
  };

  const logout = () => {
    sessionRequest.current += 1;
    sectionRequest.current += 1;
    setIdentityVerified(false);
    localStorage.removeItem("tdo_token");
    localStorage.removeItem("tdo_user");
    /* Settings keeps a copy of the user directory for an instant first paint;
       it holds emails and access, so it leaves with the session. */
    try {
      Object.keys(localStorage).filter(k => k.startsWith("tdo.settings.cache.")).forEach(k => localStorage.removeItem(k));
    } catch { /* storage unavailable */ }
    setUser(null);
    setSections(null);
    setLoading(false);
  };

  useEffect(() => {
    const token = localStorage.getItem("tdo_token");
    if (!token || !identityVerified || !user) return;
    let active = true;
    let previous: AccessVersions | null = null;
    let refreshingAccess = false;
    let refreshQueued = false;
    const refreshAccess = async () => {
      refreshQueued = true;
      if (refreshingAccess) return;
      refreshingAccess = true;
      try {
        while (active && refreshQueued && token === localStorage.getItem("tdo_token")) {
          refreshQueued = false;
          await loadSections();
        }
      } finally { refreshingAccess = false; }
    };
    const stop = subscribeAccessUpdates({
      token,
      onUpdate: event => {
        if (!active || token !== localStorage.getItem("tdo_token")) return;
        if (event.type === "session-ended") { logout(); return; }
        const next = event.versions;
        // The stream's first message is the snapshot we just loaded with
        // /auth/me and /admin/my-sections. Treating it as a change refetched
        // both of those, plus the dashboard menu, on every page.
        if (!previous) {
          previous = next;
          if (next.reach_outs !== undefined) window.dispatchEvent(new CustomEvent("tdo:reach-outs-updated"));
          return;
        }
        if (previous.access !== next.access) void refreshAccess();
        if (previous.menu !== next.menu) window.dispatchEvent(new CustomEvent("tdo:menu-invalidated"));
        if (previous.reach_outs !== next.reach_outs) window.dispatchEvent(new CustomEvent("tdo:reach-outs-updated"));
        if (previous.audit !== next.audit) window.dispatchEvent(new CustomEvent("tdo:audit-updated"));
        if (user.role === "admin" && previous.directory !== next.directory) {
          window.dispatchEvent(new CustomEvent("tdo:directory-updated"));
        }
        previous = next;
      },
    });
    return () => { active = false; stop(); };
  }, [identityVerified, user?.id, user?.role, loadSections]);

  useEffect(() => {
    const token = localStorage.getItem("tdo_token");
    if (!token || !user) return;

    const expiryMs = getTokenExpiryMs(token);
    if (!expiryMs) return;

    const delay = expiryMs - Date.now();
    if (delay <= 0) {
      if (token !== localStorage.getItem("tdo_token")) return;
      logout();
      window.location.href = "/login";
      return;
    }

    const timeoutId = window.setTimeout(() => {
      if (token !== localStorage.getItem("tdo_token")) return;
      logout();
      window.location.href = "/login";
    }, delay);

    return () => window.clearTimeout(timeoutId);
  }, [user]);

  // Only returns true once sections are loaded — prevents premature renders
  const canView = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false; // still loading
    return sections[section]?.can_view === true;
  };

  const canEdit = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_edit === true;
  };

  const canSubEdit = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit === true;
  };

  const canSubEditPrices = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_prices === true;
  };

  const canSubEditPush = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push === true;
  };

  const canSubEditDetails = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_details === true;
  };

  const canSubEditGraphs = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_graphs === true;
  };

  const canSubEditInventory = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_inventory === true;
  };

  const canSubEditNotes = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_notes === true;
  };

  const canSubEditPushViewTags = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_view_tags === true;
  };

  const canSubEditPushEditTags = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_edit_tags === true;
  };

  const canSubEditPushViewGoogleLabel = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_view_google_label === true;
  };

  const canSubEditPushEditGoogleLabel = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_edit_google_label === true;
  };

  const canSubEditPushViewStatus = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_view_status === true;
  };

  const canSubEditPushEditStatus = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_edit_status === true;
  };

  const canSubEditPushViewPrice = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_view_price === true;
  };

  const canSubEditPushEditPrice = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_edit_price === true;
  };

  const canSubEditPushViewPublishChannels = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_view_publish_channels === true;
  };

  const canSubEditPushEditPublishChannels = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_edit_publish_channels === true;
  };

  const canSubEditPushViewNotes = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_view_notes === true;
  };

  const canSubEditPushEditNotes = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_push_edit_notes === true;
  };

  const canSubViewAdsConversions = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_ads_conversions === true;
  };

  const canSubViewAdsOrderTracking = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_ads_order_tracking === true;
  };

  const canSubViewEmailKlaviyo = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_email_klaviyo === true;
  };

  const canSubViewSeoSheetData = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_seo_sheet_data === true;
  };

  const canSubViewProductErrorsInventoryUpdate = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_product_errors_inventory_update === true;
  };

  const canSubViewProductErrorsAuditInventory = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_product_errors_audit_inventory === true;
  };

  const canSubViewProductErrorsListing = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_product_errors_listing === true;
  };

  const canSubViewProductErrorsOos = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_product_errors_oos === true;
  };

  const canSubViewProductErrorsErrorOverview = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_product_errors_error_overview === true;
  };

  const canSubViewProductErrorsProductError = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_product_errors_product_error === true;
  };

  const canSubViewProductsIssues = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_products_issues === true;
  };

  const canSubViewReturnsReturnsRedo = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_returns_returns_redo === true;
  };

  const canSubViewReturnsManualReturns = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_returns_manual_returns === true;
  };

  const canSubViewCustomerServiceOverview = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_customer_service_overview === true;
  };

  const canSubViewWListWholesaleOos = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_w_list_wholesale_oos === true;
  };

  const canSubViewDesignerImages = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_designer_images === true;
  };

  const canSubViewDesignerOption1 = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_designer_option1 === true;
  };

  /* The Option 1 detail popup. `can_sub_edit_details` is a legacy column name
     kept across w_list, products and returns — it is a VIEW right. */
  const canSubViewDesignerDetails = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_edit_details === true;
  };

  const canSubViewDesignerConnections = (section: string) => {
    if (!user) return false;
    if (identityVerified && user.role === "admin") return true;
    if (sections === null) return false;
    return sections[section]?.can_sub_view_designer_connections === true;
  };

  // Returns the first page path this user has access to
  const defaultPath = (dashboards: DashboardMenuItem[]): string => identityVerified ? defaultPagePath(user, sections, dashboards) : user ? "/no-access" : "/login";

  /* Admin is already the implicit super-case of every permission below — each
     one opens with `if (user.role === "admin") return true`. Naming it makes
     the ADMIN-ONLY rules readable as themselves: deleting a tool or a component
     is not "edit this section", it is "you are an admin", and expressing that
     through some unrelated section's edit flag would have been a lie that broke
     the first time that flag moved. */
  const isAdmin = identityVerified && user?.role === "admin";

  const retryIdentity = useCallback(() => {
    setIdentityUnreachable(false);
    setLoading(true);
    void loadSections();
  }, [loadSections]);

  return {
    user, loading, login, signup, logout,
    isAdmin, identityVerified, identityUnreachable, retryIdentity,
    canView, canEdit, canSubEdit,
    canSubEditPrices, canSubEditPush, canSubEditDetails,
    canSubEditGraphs, canSubEditInventory, canSubEditNotes,
    canSubEditPushViewTags, canSubEditPushEditTags,
    canSubEditPushViewGoogleLabel, canSubEditPushEditGoogleLabel,
    canSubEditPushViewStatus, canSubEditPushEditStatus,
    canSubEditPushViewPrice, canSubEditPushEditPrice,
    canSubEditPushViewPublishChannels, canSubEditPushEditPublishChannels,
    canSubEditPushViewNotes, canSubEditPushEditNotes,
    canSubViewAdsConversions, canSubViewAdsOrderTracking,
    canSubViewEmailKlaviyo, canSubViewSeoSheetData,
    canSubViewProductErrorsInventoryUpdate, canSubViewProductErrorsAuditInventory,
    canSubViewProductErrorsListing, canSubViewProductErrorsOos,
    canSubViewProductErrorsErrorOverview, canSubViewProductErrorsProductError,
    canSubViewProductsIssues, canSubViewReturnsReturnsRedo,
    canSubViewReturnsManualReturns, canSubViewCustomerServiceOverview,
    canSubViewWListWholesaleOos,
    canSubViewDesignerImages,
    canSubViewDesignerOption1,
    canSubViewDesignerDetails,
    canSubViewDesignerConnections,
    sections, defaultPath
  };
}
