import TaskTemplateBoard from "../components/task_template/TaskTemplateBoard";
import { useDemoBoard } from "../components/task_template/useDemoBoard";

/** Task Management's workspace as reusable components, on its own saved board. Its data never reaches Task Management; only a published design does. */
export default function TaskTemplatePage({ auth }: { auth?: { user?: unknown } }) {
  useDemoBoard();
  return <TaskTemplateBoard auth={auth} />;
}
