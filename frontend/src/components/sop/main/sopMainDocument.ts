export interface MainWorkspace {
  version: 1;
  savedAt: string;
  data: Record<string, unknown>;
}

export interface MainTheme {
  mode: "light" | "dark";
  values: Record<string, string>;
}

// The source is a complete offline document. Keep its DOM contract and scripts
// isolated while mapping the original palette onto the dashboard's tokens.
function themedColor(hex: string, property: string): string {
  const digits = hex.slice(1);
  const expanded = digits.length <= 4 ? [...digits].map(c => c + c).join("") : digits;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(expanded.slice(i, i + 2), 16));
  const alpha = expanded.length === 8 ? parseInt(expanded.slice(6), 16) / 255 : 1;
  const background = /background|fill/.test(property);
  const edge = /border|outline|shadow/.test(property);
  if (/shadow/.test(property) || alpha < 0.35) return `rgb(var(--host-text-primary) / ${Math.min(alpha, 0.14)})`;
  if (r > g * 1.3 && r > b * 1.5) return background ? "var(--main-warning-soft)" : "var(--main-warning)";
  const accent = g > r * 1.15 && g > b * 0.95;
  if (accent) return background ? "var(--main-primary-soft)" : "var(--main-primary)";
  if (edge) return "var(--main-border)";
  if (background) return Math.max(r, g, b) < 65 ? "var(--main-surface)" : "var(--main-secondary)";
  return Math.min(r, g, b) > 205 ? "var(--main-text)" : "var(--main-muted)";
}

export function themeLibraryStyles(css: string): string {
  return css.replace(/([\w-]+)\s*:\s*([^;{}]+)/g, (declaration, property: string, value: string) => {
    if (property.startsWith("--")) return declaration;
    return `${property}:${value.replace(/#[\da-f]{8}\b|#[\da-f]{6}\b|#[\da-f]{4}\b|#[\da-f]{3}\b/gi, hex => themedColor(hex, property))}`;
  });
}

export function buildMainDocument(html: string, css: string, bridge: string, theme: MainTheme, canEdit: boolean, workspace: MainWorkspace | null, channel: string, preserveSourceIntroduction = false): string {
  if (!html.includes('id="sop-data"')) throw new Error("SOP library data is missing.");
  // Preserve the kit's H05 layout and calculations. Only its transport changes.
  html = html.replace(/async function refreshOutreach\(\)\{[\s\S]*?\n[ \t]*\}\r?\n(?=if\(typeof document)/, original => original.replace('function refreshOutreach()', 'function refreshOutreachDirect()') + `
async function refreshOutreach(force=true,silent=false){
  if(!window.__SOP_MAIN__||window.parent===window)return refreshOutreachDirect();
  if(outreachState.busy)return;
  outreachState.busy=true;outreachState.error='';if(!silent)renderOutreachPerformance();
  window.parent.postMessage({channel:window.__SOP_MAIN__.channel,type:'refresh-outreach',force},'*');
}
`);
  html = html.replace('queueMicrotask(refreshOutreach)', 'queueMicrotask(()=>refreshOutreach(false))');
  html = html.replace(/function renderOutreachPerformance\(\)\{[\s\S]*?(?=\s*function outreachCsvMatrix)/, report => report.replace('<div class="op-today"><strong>Today', `<p role="status" class="op-period">Auto-sync every 15 seconds · \${outreachState.busy?'Syncing…':outreachState.error?'Sync failed — showing saved data':data.mode} · Last loaded: \${esc(data.loadedAt||'Unknown')}</p><div class="op-today"><strong>Today`));
  const configuration = JSON.stringify({ theme, canEdit, workspace, channel }).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const initialTheme = Object.entries(theme.values).map(([key, value]) => `${key}:${value}`).join(";");
  return html
    // Department tabs start at their own heading and procedures. Keep the
    // complete introduction and statistics on the All procedures landing tab.
    .replace("$('main').innerHTML=hero()+", preserveSourceIntroduction ? "$('main').innerHTML=hero()+" : "$('main').innerHTML=(state.department==='all'?hero():'')+")
    // A single-department tab already has its own heading; drop the duplicate group title.
    .replace('<div class="department-title">', "<div class=\"department-title\"${state.department==='all'?'':' style=\"display:none\"'}>")
    .replace(/<style([^>]*)>([\s\S]*?)<\/style>/gi, (_, attrs, source) => `<style${attrs}>${themeLibraryStyles(source)}</style>`)
    .replace('</head>', `<style id="sop-main-theme">${css}\n:root{${initialTheme};color-scheme:${theme.mode}}</style><script id="sop-main-config">window.__SOP_MAIN__=${configuration};<\/script></head>`)
    .replace(/const DATA\s*=\s*JSON\.parse\(([^;]+)\);/, match => `${match}\nif(window.__SOP_MAIN__?.workspace?.version===1){const saved=window.__SOP_MAIN__.workspace.data;for(const key of ['sops','knowledge','customImages','outreach','abandoned','libraryView'])if(saved[key]!==undefined)DATA[key]=saved[key];}`)
    .replace("const main=clone.querySelector('#main');", "clone.querySelector('#sop-main-config')?.remove();clone.querySelector('#sop-main-bridge')?.remove();const main=clone.querySelector('#main');")
    .replace('</body>', `<script id="sop-main-bridge">${bridge}<\/script></body>`);
}
