import ProductsPage from "./ProductsPage";
import type { ComponentProps } from "react";

/** Installed Products workspace: no custom-page record or local template ID. */
export default function MasterTemplate1Page({ auth }: Pick<ComponentProps<typeof ProductsPage>, "auth">) {
  return <ProductsPage auth={auth} masterTemplate />;
}
