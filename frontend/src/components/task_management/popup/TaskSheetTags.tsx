import { useCallback, useState } from "react";
import { useDispatch } from "react-redux";
import { taskManagementApi, taskRequest } from "../../../store/taskManagementApi";
import { SheetTagsPanel, type SheetTagCategory, type SheetTagCatalog } from "../../SheetTagsPanel";

export function TaskSheetTags({ taskId, canEdit, initialTags }: {
  taskId: number; canEdit: boolean; initialTags: string[];
}) {
  const dispatch = useDispatch();
  const [value, setValue] = useState<Record<string, unknown>>({ collectionTagSelection: initialTags });
  const load = useCallback(() => taskRequest<SheetTagCatalog>(`task-management/tasks/${taskId}/tag-catalog`), [taskId]);
  const save = useCallback(async (categories: SheetTagCategory[], selectedTags: string[], previousCategoryNames: string[]) => {
    const result = await taskRequest<SheetTagCatalog>(`task-management/tasks/${taskId}/tag-catalog`, "PUT",
      { categories, selected_tags: selectedTags, previous_category_names: previousCategoryNames });
    dispatch(taskManagementApi.util.invalidateTags([{ type: "Task", id: taskId }, "Board", "Activity"]));
    return result;
  }, [taskId, dispatch]);
  return <SheetTagsPanel value={value} onChange={setValue} canEdit={canEdit} loadTagCatalog={load} saveTagCatalog={save} />;
}
