// Exercise the real custom-page renderer with intercepted API responses.
import { build } from "esbuild";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
await build({
  stdin: { contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {Provider} from 'react-redux';
    import {MemoryRouter} from 'react-router-dom';
    import {store} from './src/store';
    import {CustomPageRenderer} from './src/pages/CustomPageRenderer';
    import {DialogAppearanceContext} from './src/components/ui/DialogAppearance';
    const auth={user:{id:1,role:'admin'},canEdit:()=>true,canView:()=>true};
    createRoot(document.getElementById('root')).render(<Provider store={store}><MemoryRouter initialEntries={['/custom-page/ads-fixture']}><DialogAppearanceContext value="inventory"><CustomPageRenderer pageId="ads-fixture" auth={auth}/></DialogAppearanceContext></MemoryRouter></Provider>);
  `, resolveDir: root, loader: "tsx" },
  outfile: process.argv[2], bundle: true, format: "iife", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" },
  plugins: [{ name: "fixture-navigation", setup(builder) {
    builder.onResolve({filter: /DashboardMenuContext$/}, () => ({path:"menu",namespace:"ads-fixture"}));
    builder.onResolve({filter: /dashboardPages$/}, () => ({path:"pages",namespace:"ads-fixture"}));
    builder.onLoad({filter: /.*/,namespace:"ads-fixture"}, ({path}) => ({contents: path === "menu"
      ? "export function useDashboardMenu(){return {dashboards:[],loading:false,error:null}} export function DashboardMenuProvider({children}){return children}"
      : "export const installedPageNames=new Set(); export function prefetchDashboardPage(){} export function dashboardPage(){return null}",loader:"jsx",resolveDir:root}));
  }}],
  logLevel: "warning",
});
