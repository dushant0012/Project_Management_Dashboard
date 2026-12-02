import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { Children, createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const code = ts.transpileModule(readFileSync(new URL("./headerContent.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const compiled = { exports: {} };
new Function("require", "module", "exports", code)(createRequire(import.meta.url), compiled, compiled.exports);
const { renameHeaderContent } = compiled.exports;

test("saved header names preserve sorting controls and icons for text and label components", () => {
  const Label = ({ label }) => h("span", { className: "column-label" }, label);
  for (const label of [h("span", null, "Status"), h(Label, { label: "Status" })]) {
    let calls = 0;
    const sort = () => calls++;
    const content = [
      h("button", { key: "sort", type: "button", onClick: sort, "aria-label": "Sort by Status" },
        label, h("svg", { "data-sort-icon": true })),
      h("small", { key: "help" }, "Status details"),
    ];
    const renamed = renameHeaderContent(content, "Status", "Review state");
    const button = Children.toArray(renamed)[0];
    assert.equal(button.type, "button");
    assert.equal(button.props.onClick, sort);
    assert.equal(button.props["aria-label"], "Sort by Status");
    button.props.onClick();
    assert.equal(calls, 1);
    const html = renderToStaticMarkup(h("div", null, renamed));
    assert.match(html, />Review state<\/span>/);
    assert.match(html, /data-sort-icon="true"/);
    assert.match(html, /Status details/);
    assert.doesNotMatch(renderToStaticMarkup(h("div", null, content)), /Review state/);
  }
});
