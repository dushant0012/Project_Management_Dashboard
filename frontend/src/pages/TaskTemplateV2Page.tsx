/**
 * AI task template: the Tasks page's own TaskTemplate on demo data. It renders
 * the same component as /v2/tasks and saves the same "tasks" look, so every UI
 * change made here shows on the Tasks page too.
 */
import { useDemoBoard } from "../components/task_template/useDemoBoard";
import { TaskTemplate } from "../v2/templates/task/TaskTemplate";
import { taskTemplateSample } from "../v2/pages/taskTemplateSample";

export default function TaskTemplateV2Page() {
  useDemoBoard();
  return <TaskTemplate config={taskTemplateSample} />;
}
