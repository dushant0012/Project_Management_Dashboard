import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = ts.transpileModule(readFileSync(new URL("./WorkspacePanel.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const compiled = { exports: {} };
let location = { pathname: "/onboarding-tracker", search: "?tab=systems" };
let folds = {};
const tone = { pill: "", icon: "" };
const dependencies = {
  react: { ...React, useState: initial => React.useState(typeof initial === "object" ? folds : initial) },
  "react-router-dom": { useLocation: () => location, useNavigate: () => () => {}, NavLink: "a" },
  "../lib/railTones": { railTone: () => tone, toneOf: () => tone, NAV_ROW_ACTIVE: "tdo-nav-active", NAV_ROW_IDLE: "idle", NAV_RAIL_ACTIVE: "rail-active" },
  "../lib/navBoxSlide": { useNavBoxSlide: () => () => {} },
  "./NavSearchModal": { default: () => null, NAV_REVEAL_EVENT: "fixture-reveal" },
  "../lib/dashboardMenuIcons": { dashboardIcon: () => () => null },
  "../lib/dashboardPages": { prefetchDashboardPage: () => {} },
  "../lib/workspaceSubtabs": { WorkspaceCatalogContext: React.createContext(null) },
  "../hooks/usePinnedNavigation": { usePinnedNavigation: () => ({ pinnedIds: [], togglePin: () => {}, orderPinnedFirst: items => items }) },
  "./NavigationPinButton": { default: () => null },
};
new Function("require", "module", "exports", source)(name => dependencies[name] ?? require(name), compiled, compiled.exports);
const WorkspacePanel = compiled.exports.default;
const tabs = [{ key: "access", label: "Access" }, { key: "systems", label: "Systems" }, { key: "roles", label: "Roles" }];
const categories = [{ key: "all", label: "All systems", count: 27 }, { key: "Sensitive (Y/N)", label: "Sensitive (Y/N)", count: 11 }];

function selectedRows({ active = "systems", category = "all", collapsed = false, nested = true } = {}) {
  location = { pathname: "/onboarding-tracker", search: `?tab=${active}` };
  folds = collapsed ? { "category:systems": false } : {};
  const html = renderToStaticMarkup(React.createElement(WorkspacePanel, {
    title: "Onboarding Tracker", tabs: [{ path: location.pathname, label: "Onboarding Tracker" }],
    published: { path: location.pathname, tabs, active },
    nested: nested ? { parent: "systems", tabs: categories, active: category, select: () => {} } : null,
    drawer: false, onCloseDrawer: () => {},
  }));
  const current = [...html.matchAll(/<button\b[^>]*aria-current="page"[^>]*>(.*?)<\/button>/g)].map(match => match[1].replace(/<[^>]*>/g, ""));
  assert.equal((html.match(/\btdo-nav-active\b/g) ?? []).length, 1, "Exactly one row has the selected styling");
  assert.equal(current.length, 1, "Exactly one row is the current page");
  return current[0];
}

test("loaded nested categories select the leaf instead of the Systems parent", () => {
  assert.equal(selectedRows(), "All systems27");
  assert.equal(selectedRows({ category: "Sensitive (Y/N)" }), "Sensitive (Y/N)11");
});

test("the worksheet stays selected when no selected nested row is visible", () => {
  assert.equal(selectedRows({ nested: false }), "Systems");
  assert.equal(selectedRows({ collapsed: true }), "Systems");
  assert.equal(selectedRows({ category: "no longer present" }), "Systems");
  assert.equal(selectedRows({ active: "roles" }), "Roles");
});
