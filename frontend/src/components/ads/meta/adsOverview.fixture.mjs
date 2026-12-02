// Bundles the real Ads workspace for browser checks with a fixed menu, no application login.
import { build } from "esbuild";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../../..");
const menu = `
  const features = ['meta','columns','hierarchy','preview','refresh'].filter(name => name !== 'preview' || !location.search.includes('no-preview')).map(name => ({ key:'can_feature_ads_'+name, access:'view', kind:'action' }));
  const dashboards = [{ id:'ads',path:'/ads',label:'Ads',section:'ads',enabled:true,features }];
  export function useDashboardMenu() { return { dashboards, loading:false, error:null }; }
  export function DashboardMenuProvider({children}) { return children; }
`;
await build({
  stdin: {
    contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {Provider} from 'react-redux';
      import {configureStore} from '@reduxjs/toolkit';
      import {MemoryRouter} from 'react-router-dom';
      import AdsPage from './src/pages/AdsPage';
      import MarketingWorkspace from './src/components/MarketingWorkspace';
      import {metaAdsApi} from './src/store/metaAdsApi';
      import {adsApi} from './src/store/adsApi';
      import {taskManagementApi,setTaskDataSource} from './src/store/taskManagementApi';
      import {createDemoServer} from './src/components/task_template/demo/server';
      if (location.search.includes('task-flow')) {
        const server = createDemoServer();
        const harness = window.__taskHarness = {requests:[],failCreate:true,holdBoard:false,release:[],sheetWarning:false};
        setTaskDataSource(async args => {
          const method = args.method || 'GET';
          harness.requests.push({url:args.url,method,body:args.body});
          const creating = method === 'POST' && args.url === '/v1/designer/pipeline/items';
          if (creating && harness.failCreate) return {error:{status:503,data:{detail:'Google Sheets is not connected. Configure the existing Sheets connection before creating a task.'}}};
          if (args.url === '/task-management/board' && harness.holdBoard) await new Promise(resolve => harness.release.push(resolve));
          const result = await server(args);
          if (creating && result.data) return {data:{...result.data,sheet_synced:!harness.sheetWarning}};
          return result;
        });
      }
      const restricted = location.search.includes('restricted');
      const auth = {user:{id:1,role:restricted?'user':'admin'},sections:{ads:{can_view:!restricted}},canEdit:()=>!restricted&&!location.search.includes('readonly'),canSubViewAdsConversions:()=>false,canSubViewAdsOrderTracking:()=>false};
      const store = configureStore({reducer:{[metaAdsApi.reducerPath]:metaAdsApi.reducer,[adsApi.reducerPath]:adsApi.reducer,[taskManagementApi.reducerPath]:taskManagementApi.reducer},middleware:get=>get().concat(metaAdsApi.middleware,adsApi.middleware,taskManagementApi.middleware)});
      const tabs = [{path:'/ads',label:'Ads'}, {path:'/seo',label:'SEO'}, {path:'/klaviyo',label:'Email / Klaviyo'}, {path:'/content',label:'Content'}, {path:'/social-media',label:'Social Media'}];
      function FixtureShell() {
        const [primaryExpanded, setPrimaryExpanded] = React.useState(() => innerWidth >= 768);
        return <div className="fixture-shell" style={{display:'flex',height:'100vh',minWidth:0,width:'100%'}}>
          <aside data-fixture-primary-nav className="border-r border-dark-border bg-dark-bg2 text-dark-text" style={{width:primaryExpanded?210:60,flexShrink:0,padding:8,overflow:'hidden',boxSizing:'border-box'}}>
            <button type="button" aria-label={primaryExpanded?'Collapse primary navigation':'Expand primary navigation'} onClick={()=>setPrimaryExpanded(value=>!value)} style={{display:'block',maxWidth:'100%',padding:'8px 2px',fontSize:11}}>{primaryExpanded?'TDO OS':'TDO'}</button>
            {primaryExpanded && <p style={{marginTop:16,fontSize:12}}>Marketing</p>}
          </aside>
          <main data-fixture-workspace style={{flex:'1 1 0',height:'100%',minWidth:0,overflow:'hidden'}}>
            <MarketingWorkspace tabs={tabs}><AdsPage auth={auth}/></MarketingWorkspace>
          </main>
          <aside data-panel-host aria-label="Tools rail" className="border-l border-dark-border bg-dark-bg2" style={{position:'fixed',insetBlock:0,right:0,width:48,zIndex:60}}/>
        </div>;
      }
      createRoot(document.getElementById('root')).render(<Provider store={store}><MemoryRouter initialEntries={['/ads']}><FixtureShell/></MemoryRouter></Provider>);
    `,
    resolveDir: root, loader: "tsx", sourcefile: "ads-fixture.tsx",
  },
  outfile: process.argv[2], bundle: true, format: "iife", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" },
  plugins: [{ name: "fixed-menu", setup(builder) {
    builder.onResolve({filter: /DashboardMenuContext$/}, () => ({path:"menu",namespace:"ads-fixture"}));
    builder.onResolve({filter: /dashboardPages$/}, () => ({path:"pages",namespace:"ads-fixture"}));
    builder.onLoad({filter: /.*/,namespace:"ads-fixture"}, ({path}) => ({contents:path === "menu" ? menu : "export const installedPageNames=new Set(['AdsPage']); export function prefetchDashboardPage(){} export function dashboardPage(){return null;}",loader:"jsx",resolveDir:root}));
  }}],
  logLevel: "warning",
});
