import { useCallback } from "react";
import { api } from "../../lib/api";
import { SheetTagsPanel, type SheetTagCategory, type SheetTagCatalog } from "../SheetTagsPanel";

/** Record-owned tags for custom-page records that do not have a tag worksheet. */
export function CustomPageRecordTags({ pageId, sourceKey, rowId, canEdit }: {
  pageId: string; sourceKey: string; rowId: string; canEdit: boolean;
}) {
  const catalog = useCallback((categories: SheetTagCategory[], selected: string[]): SheetTagCatalog => ({
    exists: true, record_exists: true, source_id: sourceKey, tab_name: "Record tags", categories, selected_tags: selected,
  }), [sourceKey]);
  const load = useCallback(async () => {
    const response = await api.customPages.getRowContent(pageId, sourceKey, rowId);
    const value = response.items["record-tags"]?.value;
    return catalog(Array.isArray(value?.categories) ? value.categories : [], Array.isArray(value?.selected_tags) ? value.selected_tags : []);
  }, [pageId, sourceKey, rowId, catalog]);
  const save = useCallback(async (categories: SheetTagCategory[], selected: string[]) => {
    await api.customPages.saveRowContent(pageId, { source_key: sourceKey, row_id: rowId, content_id: "record-tags", content_kind: "tags", value: { categories, selected_tags: selected } });
    return catalog(categories, selected);
  }, [pageId, sourceKey, rowId, catalog]);
  return <SheetTagsPanel value={{}} canEdit={canEdit} onChange={() => undefined} loadTagCatalog={load} saveTagCatalog={save} />;
}
