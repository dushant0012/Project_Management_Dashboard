import { type MenuItem } from "../../task_management/RowMenu";
import { Item } from "../types";

export type ViewProps = {
  rows: Item[]; canEdit: boolean; people: string[];
  save: (item: Item, field: string, value: string) => Promise<boolean>;
  menuFor: (item: Item) => MenuItem[]; open: (id: number) => void;
};
