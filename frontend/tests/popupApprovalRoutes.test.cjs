const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const dashboards = require('../../backend/dashboard_catalog.json').dashboards;

function loadSource(relative, mocks = {}) {
  const filename = path.resolve(__dirname, relative);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const module = { exports: {} }, localRequire = createRequire(filename);
  new Function('require', 'module', 'exports', source)(name =>
    Object.hasOwn(mocks, name) ? mocks[name] : localRequire(name), module, module.exports);
  return module.exports;
}

const resolver = loadSource('../src/lib/reviewDashboard.ts');
const cases = [
  ['/customer-master', 'customer_master', 'customer'],
  ['/inventory/oos', 'product_errors', 'OOS item'],
  ['/inventory/wholesale-oos', 'customer_master', 'Wholesale OOS'],
  ['/inventory/health', 'inventory_health', 'health_detail'],
  ['/orders/chargeback-risk', 'customer_service', 'Chargeback'],
  ['/audit-template', 'audit', 'Audit'],
];

for (const [pathname, dashboardId, kind] of cases) {
  test(`real PopupApproval renders the correct review endpoint at ${pathname}`, () => {
    const { PopupApproval } = loadSource('../src/components/products/PanelApproval.tsx', {
      '../../lib/reviewDashboard': resolver,
      'react-router-dom': { useLocation: () => ({ pathname }) },
      '../../context/DashboardMenuContext': { useDashboardMenu: () => ({ dashboards }) },
      './ProductTabApproval': {
        ProductTabApproval: ({ endpoint, label }) => React.createElement('button', {
          'data-endpoint': endpoint, 'aria-label': label,
        }, 'Status'),
      },
    });
    const html = renderToStaticMarkup(React.createElement(PopupApproval, { kind, label: kind }));
    const tab = `popup.${kind.toLowerCase().replace(/[^a-z0-9_-]+/g, '_')}`;
    assert.ok(html.includes(`/products/panel-approvals/${dashboardId}/${tab}`), html);
    assert.match(html, />Status<\/button>/);
  });
}

test('canonical dashboard and dynamic workspace keys are preserved', () => {
  assert.equal(resolver.resolveReviewDashboard('/ai-usages', dashboards).id, 'ai_usages');
  assert.equal(resolver.resolveReviewDashboard('/ai-usages/activity', dashboards).id, 'ai_usages');
  assert.equal(resolver.resolveReviewDashboard('/bot-management', dashboards).id, 'bot_management');
  for (const dashboard of dashboards.filter(item => item.path.startsWith('/'))) {
    const result = resolver.resolveReviewDashboard(dashboard.path, dashboards);
    assert.ok(result, dashboard.path);
  }
  assert.equal(resolver.resolveReviewDashboard('/custom-page/my-page', dashboards).id, 'custom:my-page');
  assert.equal(resolver.resolveReviewDashboard('/custom-sheet/my-sheet', dashboards).id, 'sheet:my-sheet');
  assert.equal(resolver.resolveReviewDashboard('/ecommerce-management/d/size_chart', dashboards).id, 'ecommerce:size_chart');
  assert.equal(resolver.resolveReviewDashboard('/unknown-route', dashboards), null);
});
