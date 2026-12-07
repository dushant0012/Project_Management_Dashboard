/**
 * AI task template: the Tasks page's own TaskTemplate, config and data. It
 * renders the same component as /v2/tasks and saves the same "tasks" look, so
 * every UI change made here shows on the Tasks page too.
 */
import { TaskTemplate } from "../v2/templates/task/TaskTemplate";
import { tasksPage } from "../v2/pages/tasks";

export default function TaskTemplateV2Page() {
  return <TaskTemplate config={tasksPage} />;
}
