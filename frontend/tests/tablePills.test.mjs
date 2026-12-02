import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { createElement as h, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { patchColumnColors, resolveColumnColors } from "../src/lib/columnColors.ts";

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    contents: 'export { default as ColorableTable } from "./src/components/table/ColorableTable"; export { ProductTableView } from "./src/components/table/ProductTableView"; export { PinnableTable } from "./src/components/table/PinnableTable";',
  },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  loader: { ".css": "empty" },
});
const compiled = { exports: {} };
new Function("require", "module", "exports", outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { ColorableTable, ProductTableView, PinnableTable } = compiled.exports;
const render = cells => renderToStaticMarkup(h(ColorableTable, { id: "pill-regression" },
  h("table", null, h("tbody", null, h("tr", null, cells)))));

test("standalone pinnable tables retain local controls without adding CSV export", () => {
  const html = renderToStaticMarkup(h(PinnableTable, {
    pinScope: "standalone-regression", columns: [{ key: "name", label: "Name" }],
  }, h("thead", null, h("tr", null, h("th", null, "Name"))), h("tbody", null, h("tr", null, h("td", null, "Fixture")))));
  assert.match(html, /Pinned/);
  assert.doesNotMatch(html, /Export CSV/);
  assert.equal((html.match(/<table\b/g) || []).length, 1);
  assert.match(html, /Fixture/);
});

test("column widths preserve colgroup, header, and default sizing without duplicate columns", () => {
  for (const [colWidth, headerWidth, label, expected] of [
    [320, 280, "Name", 320],
    [undefined, 280, "Name", 280],
    ["25%", 280, "Name", 280],
    [undefined, undefined, "Name", 160],
    [undefined, 128, "Actions", 128],
  ]) {
    const html = renderToStaticMarkup(h(ProductTableView, { id: "merge-widths", localControls: true, manageColumns: false, exportEnabled: false },
      h("table", null,
        colWidth === undefined ? null : h("colgroup", null, h("col", { style: { width: colWidth } })),
        h("thead", null, h("tr", null, h("th", { style: { width: headerWidth } }, label))),
        h("tbody", null, h("tr", null, h("td", null, "Value"))))));
    assert.deepEqual([...html.matchAll(/<col style="width:(\d+)px/g)].map(match => Number(match[1])), [expected]);
    assert.equal((html.match(/<th\b/g) || []).length, 1);
  }
});

test("text, zero, and numeric values get React-owned pill targets without changing their text", () => {
  const html = render(h(Fragment, null,
    h("td", null, "Active"), h("td", null, 0), h("td", null, 1234.5)));
  assert.match(html, /<td><span data-cell-value="true">Active<\/span><\/td>/);
  assert.match(html, /<td><span data-cell-value="true">0<\/span><\/td>/);
  assert.match(html, /<td><span data-cell-value="true">1234\.5<\/span><\/td>/);
});

test("existing links, action buttons, media, and expanded detail cells keep their markup", () => {
  const cells = [
    h("td", { key: "link" }, h("a", { href: "/products/123", className: "product-link" }, "Product 123")),
    h("td", { key: "action" }, h("button", { type: "button", className: "action-control", disabled: true }, "Retry")),
    h("td", { key: "media" }, h("img", { src: "/preview.png", alt: "Creative", width: 24, loading: "lazy" })),
    h("td", { key: "details", colSpan: 3 }, "Expanded details"),
  ];
  const html = render(cells);
  for (const cell of cells) assert.ok(html.includes(renderToStaticMarkup(cell)));
  assert.equal(html.includes("data-cell-value"), false);
});

test("saved value colors override a column and reset back to its colors without mutating preferences", () => {
  const saved = { pillColor: "#111111", textColor: "#ffffff", valueColors: { active: { pillColor: "#00ff00", textColor: "#000000" } } };
  assert.equal(resolveColumnColors(saved, " Active ").pillColor, "#00ff00");
  const reset = patchColumnColors(saved, { pillColor: null, textColor: null }, "Active");
  assert.equal(resolveColumnColors(reset, "active").pillColor, "#111111");
  assert.equal(resolveColumnColors(reset, "active").textColor, "#ffffff");
  assert.equal(reset.valueColors, undefined);
  assert.equal(saved.valueColors.active.pillColor, "#00ff00");
});
