const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const filename = path.resolve(__dirname, '../src/components/ui/PopupHeader.tsx');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const localRequire = createRequire(filename);
const loaded = { exports: {} };
new Function('require', 'module', 'exports', compiled)(name => {
  if (name.endsWith('.css')) return {};
  // Keep the durable review control's boundary visible without making API calls.
  if (name === '../products/PanelApproval') return {
    PopupApproval: ({ kind, label }) => React.createElement('button', {
      'data-review-kind': kind, 'aria-label': `${label} status`,
    }, 'Status'),
  };
  return localRequire(name);
}, loaded, loaded.exports);
const { PopupHeader } = loaded.exports;

test('every shared header includes a review even when callers omit status', () => {
  const html = renderToStaticMarkup(React.createElement(PopupHeader, { title: 'Details' }));
  assert.match(html, /data-review-kind="detail"/);
  assert.equal((html.match(/>Status<\/button>/g) || []).length, 1);
});

test('health badge supplements the dropdown instead of replacing it', () => {
  const html = renderToStaticMarkup(React.createElement(PopupHeader, {
    title: 'Cinderella Couture', review: { kind: 'health_detail', label: 'Health details' },
    status: React.createElement('span', null, 'Needs fixing'),
  }));
  assert.match(html, /data-review-kind="health_detail"/);
  assert.match(html, /Needs fixing/);
  assert.equal((html.match(/>Status<\/button>/g) || []).length, 1);
});

test('existing popup review keys remain unchanged without duplicate dropdowns', () => {
  const html = renderToStaticMarkup(React.createElement(PopupHeader, {
    title: '1775', review: { kind: 'Products', label: 'Product' },
  }));
  assert.match(html, /data-review-kind="Products"/);
  assert.equal((html.match(/>Status<\/button>/g) || []).length, 1);
});

test('every built-in and future custom template renders the shared record tabs', () => {
  const compile = (source, dependencies = {}) => {
    const module = { exports: {} };
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    new Function('require', 'module', 'exports', code)(name => name.endsWith('.css') ? {} : dependencies[name] || localRequire(name), module, module.exports);
    return module.exports;
  };
  const productHeader = compile(fs.readFileSync(path.resolve(__dirname, '../src/components/products/ProductPopupHeader.tsx'), 'utf8'), { '../ui/PopupHeader': { PopupHeader } });
  const templateTypes = compile(fs.readFileSync(path.resolve(__dirname, '../src/lib/customPageTemplates.ts'), 'utf8')).BUILT_IN_CUSTOM_PAGE_TEMPLATE_TYPES;
  const rowSource = fs.readFileSync(path.resolve(__dirname, '../src/components/shipping-cost-control/ShippingRowModal.tsx'), 'utf8');
  const parsed = ts.createSourceFile('row.tsx', rowSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let tabsExpression, sharedCondition, compactCondition;
  const walk = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'sharedTemplateChrome') sharedCondition = node.initializer.getText(parsed);
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'compactDialog') compactCondition = node.initializer.getText(parsed);
    if (ts.isJsxExpression(node) && node.expression?.getText(parsed).startsWith('!hideTabBar &&')) tabsExpression = node.expression.getText(parsed);
    ts.forEachChild(node, walk);
  };
  walk(parsed);
  assert.ok(tabsExpression && sharedCondition && compactCondition);
  // Render the real branch from the record modal with the real tab/header components.
  const { Fixture } = compile(`import { ProductPopupHeader, ProductPopupTabs } from 'record-chrome';
    import { Plus } from 'lucide-react';
    export function Fixture({templateType, canConfigure}) {
      const productStyle = false, collectionStyle = false, hideTabBar = false, showOverview = true;
      const sharedTemplateChrome = ${sharedCondition}; const compactDialog = ${compactCondition};
      const inventoryTabsId = 'template-record';
      const active = 'overview', setActive = () => {}, setAddOpen = () => {};
      const extraTabs = [{id:'notes',label:'Notes',badge:2}];
      const visibleTabs = [{id:'work',label:'Work',contents:[]}];
      return <div data-compact={compactDialog}><ProductPopupHeader title="Dubai Dress" context="Collection" />{${tabsExpression}}</div>;
    }`, { 'record-chrome': productHeader });
  for (const templateType of [...templateTypes, 'new-custom-template']) {
    for (const canConfigure of [true, false]) {
      const html = renderToStaticMarkup(React.createElement(Fixture, { templateType, canConfigure }));
      assert.match(html, /data-compact="true"/, templateType);
      assert.match(html, /id="template-record-overview" aria-controls="template-record-panel"/, templateType);
      assert.match(html, /class="tm-e product-popup-tabs"/, templateType);
      assert.match(html, /data-review-kind="Collection"/, templateType);
      for (const label of ['Overview', 'Notes', 'Work']) assert.ok(html.includes(`>${label}</span>`), `${templateType}: ${label}`);
      assert.equal(html.includes('aria-label="Add tab"'), canConfigure, `${templateType}: configuration access`);
    }
  }
});
