import { createContext, useContext } from "react";

export const DialogAppearanceContext = createContext<"default" | "inventory">("default");
export const useDialogAppearance = () => useContext(DialogAppearanceContext);
