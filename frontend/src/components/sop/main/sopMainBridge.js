/* Runs only inside the isolated SOP Main document. No host credentials enter it. */
(() => {
  const config = window.__SOP_MAIN__;
  if (!config || window.parent === window) return;
  const send = (type, payload = {}) => window.parent.postMessage({ channel: config.channel, type, ...payload }, '*');
  const navigation = () => Array.from(document.querySelectorAll('.nav-button[data-nav]'), button => ({
    id: button.dataset.nav,
    label: button.querySelector('span')?.textContent || button.dataset.nav,
    active: button.classList.contains('active'),
  }));
  // The dashboard owns the horizontal navigation; keep it in sync when search,
  // owner links or the original library change the selected section.
  const filters = () => ({
    view: state.view, query: state.view === 'sources' ? kbState.query : state.query,
    owner: state.owner, cadence: state.cadence,
    owners: [...new Set(SOP.filter(s => !DATA.libraryDepartments || DATA.libraryDepartments.includes(s.department)).map(s => s.owner))].sort(),
  });
  const navObserver = new MutationObserver(() => send('navigation', { items: navigation(), filters: filters() }));
  for (const id of ['department-nav', 'reference-nav']) {
    const nav = document.getElementById(id);
    if (nav) navObserver.observe(nav, { childList: true, subtree: true, attributes: true });
  }
  const content = document.getElementById('main');
  if (content) navObserver.observe(content, { childList: true, subtree: true });
  let modalOpen = false;
  let libraryScroll = null;
  const syncModal = () => {
    const open = Array.from(document.querySelectorAll('dialog')).some(dialog => dialog.open);
    if (open === modalOpen) return;
    if (open) libraryScroll = { left: window.scrollX, top: window.scrollY };
    modalOpen = open;
    document.documentElement.dataset.mainModalOpen = String(open);
    send('modal', { open });
  };
  const modalObserver = new MutationObserver(syncModal);
  for (const dialog of document.querySelectorAll('dialog')) modalObserver.observe(dialog, { attributes: true, attributeFilter: ['open'] });
  const applyTheme = theme => {
    for (const [key, value] of Object.entries(theme.values)) document.documentElement.style.setProperty(key, value);
    document.documentElement.style.colorScheme = theme.mode;
  };
  const setAccess = canEdit => {
    config.canEdit = Boolean(canEdit);
    document.documentElement.dataset.mainReadonly = String(!config.canEdit);
  };
  applyTheme(config.theme);
  setAccess(config.canEdit);
  // srcdoc uses an opaque origin; changing its history can be disallowed.
  const replaceHistory = history.replaceState.bind(history);
  history.replaceState = (...args) => { try { replaceHistory(...args); } catch { /* parent shares durable links */ } };
  const snapshot = () => ({ version: 1, savedAt: new Date().toISOString(), data: {
    sops: DATA.sops, knowledge: DATA.knowledge, customImages: CUSTOM_IMAGES,
    outreach: DATA.outreach, abandoned: DATA.abandoned, libraryView,
  } });
  let lastSaved = JSON.stringify(snapshot().data);
  let dirty = false;
  const reportDirty = () => {
    const next = JSON.stringify(snapshot().data) !== lastSaved;
    if (next !== dirty) { dirty = next; send('dirty', { dirty }); }
  };
  const blockEdits = e => {
    if (config.canEdit || !(e.target instanceof Element)) return;
    if (e.target.closest('[data-edit-assignments], [data-add-screenshot], [data-remove-screenshot], #assignment-form, [data-kb-link-form], [data-kb-question-form], .op-imports')) {
      e.preventDefault(); e.stopImmediatePropagation();
    }
  };
  ['click', 'submit', 'change'].forEach(event => document.addEventListener(event, blockEdits, true));
  // Save only on explicit request; report unsaved edits separately.
  const interval = window.setInterval(reportDirty, 2000);
  window.addEventListener('pagehide', () => { window.clearInterval(interval); navObserver.disconnect(); modalObserver.disconnect(); });
  window.addEventListener('message', e => {
    if (e.source !== window.parent || e.data?.channel !== config.channel) return;
    switch (e.data.type) {
      case 'theme': applyTheme(e.data.theme); break;
      case 'access': setAccess(e.data.canEdit); break;
      case 'poll-outreach':
        if (state.active === 'H05' && document.getElementById('sop-dialog')?.open &&
            document.getElementById('outreach-performance') && !outreachState.busy &&
            !document.activeElement?.closest('#outreach-custom, #outreach-store, #outreach-area')) refreshOutreach(false, true);
        break;
      case 'outreach-result': {
        if (Array.isArray(e.data.data?.leads) && Array.isArray(e.data.data?.events)) {
          DATA.outreach = e.data.data;
          const baseline = JSON.parse(lastSaved);
          baseline.outreach = DATA.outreach;
          lastSaved = JSON.stringify(baseline);
        }
        outreachState.busy = false;
        outreachState.error = e.data.error || '';
        if (!document.activeElement?.closest('#outreach-custom, #outreach-store, #outreach-area')) renderOutreachPerformance();
        reportDirty();
        break;
      }
      case 'poll-abandoned':
        if (state.active === 'R07' && document.getElementById('sop-dialog')?.open &&
            document.getElementById('abandoned-performance') && !abandonedState.busy &&
            !document.activeElement?.closest('#abandoned-custom')) refreshAbandoned(false, true);
        break;
      case 'abandoned-result': {
        if (e.data.data?.records && Array.isArray(e.data.data.records)) {
          DATA.abandoned = e.data.data;
          // Sync is already persisted on the server; it is not an unsaved edit.
          const baseline = JSON.parse(lastSaved);
          baseline.abandoned = DATA.abandoned;
          lastSaved = JSON.stringify(baseline);
        }
        abandonedState.busy = false;
        abandonedState.error = e.data.error || '';
        if (!document.activeElement?.closest('#abandoned-custom')) renderAbandonedPerformance();
        reportDirty();
        break;
      }
      case 'viewport-restored':
        if (!modalOpen && libraryScroll) {
          const position = libraryScroll; libraryScroll = null;
          window.requestAnimationFrame(() => window.scrollTo({ ...position, behavior: 'instant' }));
        }
        break;
      case 'navigate': if (navigation().some(item => item.id === e.data.id)) navigate(e.data.id); break;
      case 'filter': {
        const controls = { query: ['search', 'input'], owner: ['owner-filter', 'change'], cadence: ['cadence-filter', 'change'] };
        if (!Object.hasOwn(controls, e.data.key) || typeof e.data.value !== 'string') break;
        const [id, event] = controls[e.data.key];
        const control = document.getElementById(id);
        if (control) { control.value = e.data.value; control.dispatchEvent(new Event(event, { bubbles: true })); }
        break;
      }
      case 'reset-filters':
        if (state.view === 'sources') {
          const search = document.getElementById('search'); search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true }));
        } else resetFilters();
        break;
      case 'snapshot': if (config.canEdit) send('snapshot', { snapshot: snapshot(), requestId: e.data.requestId }); break;
      case 'saved': lastSaved = e.data.fingerprint; reportDirty(); break;
      case 'export': saveLibrary(); break;
      case 'open': if (typeof e.data.id === 'string' && SOP.some(s => s.id === e.data.id)) openSop(e.data.id, { updateHash: false }); break;
      case 'copied': toast('Procedure link copied.'); break;
    }
  });
  // Use host links and clipboard rather than about:srcdoc URLs.
  document.addEventListener('click', e => {
    if (e.target.closest('#copy-link')) { e.preventDefault(); e.stopImmediatePropagation(); send('copy', { id: state.active }); }
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && !document.getElementById('sop-dialog').open) {
      e.preventDefault(); e.stopImmediatePropagation(); send('focus-search');
    }
  }, true);
  const stamp = document.querySelector('.side-bottom');
  if (stamp) stamp.innerHTML = stamp.innerHTML.replace('Version 1.4', 'Version 1.5');
  send('ready', { items: navigation(), filters: filters(), sourceUrl: document.querySelector('.side-bottom a')?.href });
  syncModal();
})();
