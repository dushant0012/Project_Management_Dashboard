import { configureStore } from "@reduxjs/toolkit";
import { adsApi }             from "./adsApi";
import { seoApi }             from "./seoApi";
import { klaviyoApi }         from "./klaviyoApi";
import { customerServiceApi } from "./customerServiceApi";
import { warehouseApi }       from "./warehouseApi";
import { contentApi }         from "./contentApi";
import { merchandisingApi }   from "./merchandisingApi";
import { metaAdsApi }         from "./metaAdsApi";
import { driveApi }           from "./driveApi";
import { taskManagementApi }  from "./taskManagementApi";
import { v2Api }              from "../v2/api/v2Api";

export const store = configureStore({
  reducer: {
    [adsApi.reducerPath]:             adsApi.reducer,
    [seoApi.reducerPath]:             seoApi.reducer,
    [klaviyoApi.reducerPath]:         klaviyoApi.reducer,
    [customerServiceApi.reducerPath]: customerServiceApi.reducer,
    [warehouseApi.reducerPath]:       warehouseApi.reducer,
    [contentApi.reducerPath]:         contentApi.reducer,
    [merchandisingApi.reducerPath]:   merchandisingApi.reducer,
    [metaAdsApi.reducerPath]:         metaAdsApi.reducer,
    [driveApi.reducerPath]:           driveApi.reducer,
    [taskManagementApi.reducerPath]:  taskManagementApi.reducer,
    [v2Api.reducerPath]:              v2Api.reducer,
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware()
      .concat(adsApi.middleware)
      .concat(seoApi.middleware)
      .concat(klaviyoApi.middleware)
      .concat(customerServiceApi.middleware)
      .concat(warehouseApi.middleware)
      .concat(contentApi.middleware)
      .concat(merchandisingApi.middleware)
      .concat(metaAdsApi.middleware)
      .concat(driveApi.middleware)
      .concat(taskManagementApi.middleware)
      .concat(v2Api.middleware),
});

export type RootState   = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
