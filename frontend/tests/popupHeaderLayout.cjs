const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const {renderToStaticMarkup} = require('react-dom/server');
const source = path.resolve('src/components/ui/PopupHeader.tsx');
const compiled = ts.transpileModule(fs.readFileSync(source,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const loaded={exports:{}};
new Function('require','module','exports',compiled)(name => name.endsWith('.css') ? {} : name.endsWith('/PanelApproval') ? {PopupApproval:()=>React.createElement('button',{className:'pta-pill'},'Status')} : require(name),loaded,loaded.exports);
const titleSource = fs.readFileSync('src/components/task_management/popup/TitleInput.tsx','utf8');
const titleCompiled = ts.transpileModule(titleSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const titleModule={exports:{}};
new Function('require','module','exports',titleCompiled)(require,titleModule,titleModule.exports);
const h=React.createElement;
const cases=[['customer',1400,'(276) 632 - 7484 MILLNER',false],['task',1400,'Shoot product reels',true],['audit',1400,'Wrong website/domain connected',true],['collection',1400,'The Dress Outlet',false],['health',900,'Cinderella Couture',false],['inventory',900,'Inventory item',false,'inventory-modal inventory-record-modal'],['narrow',360,'Task title',true],['long',360,'A very long record title that must wrap without hiding status or pushing controls outside the popup',true]];
const html=cases.map(([id,width,title,edit,skin])=>`<div class="${skin || ''}"><section role="dialog" id="${id}" style="width:${width}px;max-width:100%;margin-bottom:12px;border:1px solid #ccd">${renderToStaticMarkup(h(loaded.exports.PopupHeader,{crumbs:'Records',kind:h('span',{className:'tm-pillbtn'},'Record'),title:edit?h(titleModule.exports.TitleInput,{value:title,disabled:false,onSave:async()=>true}):h('h2',{className:'tm-ttl'},title),actions:h('button',{'aria-label':'Close'},'X')}))}</section></div>`).join('');
const css=['src/components/task_management/template.css','src/components/products/productPopup.css','src/components/products/productTabApproval.css','src/components/inventory/InventoryWorkspace.css'].map(p=>fs.readFileSync(p,'utf8')).join('\n');
const dir=path.resolve(process.env.POPUP_LAYOUT_OUTPUT || '../../output/popup-header-audit');fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(dir,'layout.html'),`<!doctype html><html><head><style>*{box-sizing:border-box}body{font-family:Arial;margin:16px}button,textarea{font:inherit}.flex-1{flex:1}.min-w-0{min-width:0}:root{--text:20 25 35;--text2:60 65 75;--bg2:255 255 255;--border:210 215 225;--font-head:Arial;--head-w:700}${css}</style></head><body>${html}<pre id="result"></pre><script>const results=[...document.querySelectorAll('section')].map(s=>{const t=s.querySelector('.popup-header-title').getBoundingClientRect(),p=s.querySelector('.popup-header-status').getBoundingClientRect(),head=s.getBoundingClientRect(),a=s.querySelector('.popup-header-actions').getBoundingClientRect();return {id:s.id,title:{top:t.top,height:t.height,width:t.width},status:{top:p.top,height:p.height},gap:p.left-t.right,sameRow:Math.abs((p.top+p.height/2)-(t.top+t.height/2))<2,contained:p.right<=head.right+1&&t.right<=head.right+1,actionsAbove:a.bottom<=t.top+1}});document.querySelector('#result').textContent=JSON.stringify(results)</script></body></html>`);
console.log(path.join(dir,'layout.html'));

const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');
const chrome=process.env.CHROME_BIN || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
for (const viewport of [1600, 390]) {
const run=spawnSync(chrome,['--headless','--disable-gpu','--no-sandbox','--disable-software-rasterizer','--no-first-run','--no-default-browser-check',`--window-size=${viewport},1200`,`--user-data-dir=${dir}/layout-profile`, '--dump-dom', 'file:///'+path.join(dir,'layout.html').replaceAll('\\','/')],{encoding:'utf8',timeout:45000,maxBuffer:5000000});
assert.equal(run.status,0,run.error?.message || run.stderr);
fs.writeFileSync(path.join(dir,'rendered.html'),run.stdout);
const results=JSON.parse(run.stdout.match(/<pre id="result">(.*?)<\/pre>/s)?.[1] || 'null');
assert.ok(results?.length===cases.length,'all fixtures rendered');
for(const result of results){
 assert.ok(result.contained,`${result.id}: header content overflows`);
 assert.ok(result.actionsAbove,`${result.id}: actions share title row`);
 if(result.id!=='long' && (viewport===1600 || result.id==='narrow')){
  assert.equal(result.title.height,26,`${result.id}: short title wraps unexpectedly`);
  assert.equal(result.gap,viewport===1600?12:8,`${result.id}: status must immediately follow title`);
  assert.ok(result.sameRow,`${result.id}: status must align vertically with title`);
 }
}
console.log(`PASS: ${viewport}px viewport, eight header layouts`);
}
console.log('PASS: eight rendered header layouts, including editable titles and narrow widths');
