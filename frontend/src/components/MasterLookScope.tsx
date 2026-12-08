import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { designAttributes, setAppliedDesign } from "./task_template/design/design";
import { useAuditDesign, useAuditDraft, useAuditSurfaceShown } from "../lib/auditDesign";
import { loadGoogleFonts } from "../lib/googleFonts";
import { auditLinkedPage, masterLinkedPage, masterLookAttributes, masterLookVariables, MASTER_LOOK_VARIABLES, useMasterDraft, useMasterLook, type MasterLook } from "../lib/masterShared";

import { useGetLookQuery, useGetMasterLookQuery } from "../v2/api/v2Api";
import { AUDIT_V2_ALIASES, AUDIT_V2_PAGES, useAuditV2Draft } from "../v2/templates/audit/auditDesign";
import { useV2MasterDraft } from "../v2/templates/master/design";
import { MASTER_V2_ALIASES, MASTER_V2_PAGES } from "../v2/templates/master/sharedLook";

const ATTRIBUTES = Object.keys(masterLookAttributes({ headerColor: "x", stripes: true, gridLines: true, buttonColor: "x" } as MasterLook))
  .concat(["data-ml-header-size", "data-ml-header-case", "data-ml-font", "data-ml-row", "data-ml-filter-h", "data-ml-filter-text"]);

/** True while the Audit Template design is the one pop-ups read (see setAppliedDesign): cleared once, when leaving the audit pages. */
let auditWasApplied = false;

/** Applies the Master Template design to whichever Master-linked page is open. Renders nothing. */
export function MasterLookScope() {
  // The open Customize editor's draft shows live; otherwise the saved look.
  const savedLook = useMasterLook();
  const masterLook = useMasterDraft() ?? savedLook;
  const { pathname, search } = useLocation();
  // A page linked to the Audit Template shows the Audit Template look; every other Master-linked page shows the Master look.
  // A page linked to the Audit Template by its path, or any page showing the Audit Template's own components (HealthHub, AuditPage).
  const showingAuditSurface = useAuditSurfaceShown();
  const onAuditPage = Boolean(auditLinkedPage(pathname, search)) || showingAuditSurface;
  // The AI audit template and the pages linked to it (SEO, Customer Service, Ads) have their own design; the AI master template's pages have the Master's.
  const auditV2 = AUDIT_V2_PAGES.includes(pathname) || AUDIT_V2_ALIASES.includes(pathname);
  const v2Page = pathname === "/master-template-v2" || auditV2 || MASTER_V2_PAGES.some(item => pathname === `/v2/${item.slug}`) || MASTER_V2_ALIASES.includes(pathname);
  const { data: v2Look } = useGetMasterLookQuery(undefined, { skip: !v2Page || auditV2, pollingInterval: v2Page && !auditV2 ? 30000 : 0, refetchOnMountOrArgChange: true });
  const { data: auditLook } = useGetLookQuery("audit-template", { skip: !auditV2, pollingInterval: auditV2 ? 30000 : 0, refetchOnMountOrArgChange: true });
  const v2Draft = useV2MasterDraft();
  const auditDraft = useAuditV2Draft();
  const look = auditV2 ? auditDraft ?? auditLook?.design : v2Page ? v2Draft ?? v2Look?.design : onAuditPage ? undefined : masterLook;
  const page = v2Page ? { path: pathname } : onAuditPage ? auditLinkedPage(pathname, search) : masterLinkedPage(pathname, search);
  const active = Boolean(look && page && !look.excludedPages?.includes(page.path));
  useEffect(() => {
    const body = document.body;
    if (v2Page) body.setAttribute("data-v2-master", ""); else body.removeAttribute("data-v2-master");
    const attributes = active ? masterLookAttributes(look) : {};
    const variables = active ? masterLookVariables(look) : {};
    ATTRIBUTES.forEach(name => { const value = attributes[name]; if (value === undefined) body.removeAttribute(name); else body.setAttribute(name, value); });
    MASTER_LOOK_VARIABLES.forEach(name => { if (variables[name]) body.style.setProperty(name, variables[name]); else body.style.removeProperty(name); });
    if (active) loadGoogleFonts([look?.fontFamily, look?.headerFont].filter((name): name is string => Boolean(name)));
  }, [active, look, v2Page]);
  // The Audit Template design (Customize): marks on <html> that design.css reads, on audit-linked pages only; the open editor's draft shows live.
  const { design } = useAuditDesign();
  const draft = useAuditDraft();
  // Pop-ups opened on an audit page start from the tabs this design publishes (blocks.tsx).
  if (onAuditPage) { setAppliedDesign(draft ?? design); auditWasApplied = true; }
  else if (auditWasApplied) { setAppliedDesign({}); auditWasApplied = false; }
  // data-audit-design: the Audit Template's own rules (audit_template/customize/auditDesign.css) apply only where it is set.
  const marks = JSON.stringify(onAuditPage ? { ...designAttributes(draft ?? design), "data-audit-design": "" } : {});
  useEffect(() => {
    const root = document.documentElement;
    const set = JSON.parse(marks) as Record<string, string>;
    Object.entries(set).forEach(([name, value]) => root.setAttribute(name, value));
    return () => Object.keys(set).forEach(name => root.removeAttribute(name));
  }, [marks]);
  return null;
}
