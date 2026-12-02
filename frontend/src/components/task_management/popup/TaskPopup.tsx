import { TitleInput } from "./TitleInput";
export { TitleInput } from "./TitleInput";
/*
 * The pop-up for a task, or for a step at any depth (Loom 3: a step opens
 * "its own pop-up… same file, same tag, same everything"). Tabs: Overview,
 * Steps, Checklist, Files & Sheets, Tags, Activity, with the small comment box
 * under every tab but Overview. A task's Overview (owner's Loom, 23 Nov 2026):
 * traffic lights | fields, then subtasks | notes, then a little files area.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, Copy, CalendarDays, CircleDot, ClipboardCopy, Clapperboard, Flag, Layers, Link2, ListTodo, Palette, Pencil, Plus, Trash2, User, X } from "lucide-react";
import { ConfirmDialog } from "../../customer-master/ConfirmDialog";
import {
  COMPLETION_PENDING_STATUS, PRIORITY_LEVELS, statusPendingApproval, statusReviewRejected,
} from "../../designer/pipelineShared";
import {
  errorMessage, useSetTaskBoardStatusMutation, useAddCommentMutation, useApplyOpsMutation, useDeleteCommentMutation, useEditCommentMutation,
  useGetTaskQuery, useLazyGetTaskQuery, usePatchTaskMutation,
} from "../../../store/taskManagementApi";
import { useEscapeLayer } from "../escape";
import { RowMenu, type MenuItem } from "../RowMenu";
import { ProvidedSignals } from "../../task_template/views/signals";
import {
  PRIORITY_CHOICES, priorityChoice, priorityValue, TaskPriorityPicker, useTaskLook, BoardStatusPill, useTaskStatuses, ChoiceMenu, PriorityFlag, SaveState, StatusPill, STEP_STATUS_OPTIONS, TASK_STATUS_OPTIONS, priorityLevel, taskStatusLevel,
  type SaveStateValue,
  PersonMenu, SubtaskIcon,
} from "../ui";
import {
  assigneeChoices, countSteps, findStep, groupTitleFor, isLinkedStyle, listColor, newClientId, peopleOf, stepStatus, styleLabel, MAX_NOTES, MAX_TRAFFIC_LIGHTS,
  type ActivityEntry, type Asset, type AssetKind, type BoardResponse, type BoardTask, type Me, type Op, type Step, type TaskDetail, type TaskNote, type TaskPatch, type TrafficLight,
  listLabel, listName,
  baseStatusOf, statusHome, type BoardStatus
} from "../model";
import { ColorDot } from "../BoardIcons";
import { StepAdder } from "../../task_template/views/steps";
import { WorkPopup, type PopupTab } from "./WorkPopup";
import { ComboField } from "./ComboField";
import { ActivityTab, AddInput, AssetPreview, ChecklistTab, CommentBox, FilesMini, InlineRename, StepFilesTab, TagsTab, TaskFilesTab } from "./parts";
import {
  AddBlockPanel, BLOCKS, CustomBlockView, customIcon, FreshBlock, PanelButtons, PathBlock, PicsBlock, ProofBlock, StatusBlock, StepBoardBlock, TabsPanel, TreeBlock,
  useLayoutTabs, usePopupLayout, type BlockId,
} from "./blocks";
import { StepsTab } from "./StepsTab";
import { appliedDesign } from "../../task_template/design/design";
import { BotTools } from "../BotDetails";
import RunReports from "../RunReports";
import WorkReports from "../WorkReports";
import { TaskSheetTags } from "./TaskSheetTags";

type Notify = (text: string, tone?: "ok" | "error", action?: { label: string; run: () => void }) => void;

export type TaskPopupProps = {
  embeddedTab?: "steps" | "checklist" | "files" | "tags" | "activity";
  emptyDetail?: TaskDetail;
  onEnsureTask?: () => Promise<number | undefined>;
  taskId: number;
  path: string[];
  depth: number;
  connectionKey: string;
  board: BoardResponse | undefined;
  onDuplicate?: (taskId: number) => void;
  initialTab?: BlockId;
  onGuardDone?: (task: BoardTask, proceed: () => void) => void;
  onClose: () => void;
  onOpenPath: (path: string[], tab?: BlockId) => void;
  /** Top-level tasks in on-screen order, for the previous/next arrows. */
  siblingTaskIds?: number[];
  onOpenTask?: (id: number, tab?: BlockId) => void;
  onNavigate: (depth: number) => void;
  onDeleted: () => void;
  notify: Notify;
};

export default function TaskPopup({ embeddedTab, emptyDetail, onEnsureTask, initialTab, onDuplicate, onGuardDone, taskId, path, depth, connectionKey, board, onClose, onOpenPath, onNavigate, onDeleted, notify, siblingTaskIds, onOpenTask }: TaskPopupProps) {
  const presentation = { embedded: Boolean(embeddedTab), hideChrome: Boolean(embeddedTab) };
  const { currentData: savedDetail, isError, refetch } = useGetTaskQuery(taskId, { skip: !taskId, pollingInterval: 20_000, skipPollingIfUnfocused: true });
  const initialEmptyDetail = useRef(emptyDetail);
  const detail = taskId ? savedDetail ?? initialEmptyDetail.current : emptyDetail;
  const [applyOps] = useApplyOpsMutation();
  const [setTaskBoardStatus] = useSetTaskBoardStatusMutation();
  const [patchTask] = usePatchTaskMutation();
  const [addComment] = useAddCommentMutation();
  const [editComment] = useEditCommentMutation();
  const [deleteComment] = useDeleteCommentMutation();
  const [loadTask] = useLazyGetTaskQuery();
  const [tab, setTab] = useState<BlockId>(initialTab ?? "overview");
  const [panel, setPanel] = useState<"tabs" | "add" | null>(null);
  const layoutApi = usePopupLayout(path.length ? "step" : "task");
  const { tabs: tabItems, inOverview } = useLayoutTabs(layoutApi.layout);
  const [confirm, setConfirm] = useState<{ title: string; detail: string; run: () => void; label?: string } | null>(null);
  useEscapeLayer(() => setConfirm(null), Boolean(confirm));

  const pathKey = path.join("/");
  const task = detail?.task;
  const me: Me | undefined = detail?.me ?? board?.me;
  const step = detail && path.length ? findStep(detail.steps, path) : null;
  const lists = board?.lists ?? [];
  const groupTitle = task ? groupTitleFor(task, lists) : "";
  const groupColor = listColor(lists, groupTitle);
  const ensureTask = useCallback(async () => {
    const id = taskId || await onEnsureTask?.();
    // Load the created record before the first write so its optimistic cache update has a target.
    if (id && !savedDetail) await loadTask(id, true).unwrap();
    return id;
  }, [taskId, savedDetail, onEnsureTask, loadTask]);

  const run = useCallback(async (ops: Op[], okText?: string) => {
    try {
      const id = await ensureTask();
      if (!id) return false;
      await applyOps({ connectionKey, id, ops }).unwrap();
      if (okText) notify(okText);
      return true;
    } catch (error) {
      notify(errorMessage(error), "error");
      return false;
    }
  }, [applyOps, connectionKey, ensureTask, notify]);

  const patch = useCallback(async (changes: TaskPatch) => {
    try {
      await patchTask({ connectionKey, id: taskId, patch: changes }).unwrap();
      return true;
    } catch (error) {
      notify(errorMessage(error), "error");
      return false;
    }
  }, [patchTask, connectionKey, taskId, notify]);

  // ---- the record this pop-up shows: the task itself, or one of its steps
  const record = useMemo(() => {
    if (!detail) return null;
    if (!path.length) {
      return { steps: detail.steps, checklist: detail.checklist, tags: detail.task.tags, stepFiles: [] as NonNullable<Step["files"]> };
    }
    if (!step) return null;
    return { steps: step.subtasks || [], checklist: step.checklist || [], tags: step.tags || [], stepFiles: step.files || [] };
  }, [detail, path.length, step]);

  const scoped = (op: Op): Op => (path.length ? { ...op, step_path: path } : op);
  const activity = useMemo<ActivityEntry[]>(() => {
    const all = detail?.activity ?? [];
    return path.length ? all.filter((e) => e.step_id === pathKey || e.step_id.startsWith(`${pathKey}/`)) : all;
  }, [detail?.activity, path.length, pathKey]);

  const isBotReport = Boolean(detail?.task.style?.startsWith("Bot report: "));
  const tagSuggestions = useMemo(() => {
    const seen = new Set<string>();
    for (const row of board?.tasks ?? []) {
      if (isBotReport && row.style !== detail?.task.style) continue;
      for (const tag of row.tags) seen.add(tag);
    }
    const walk = (steps: Step[]) => steps.forEach((s) => { (s.tags || []).forEach((t) => seen.add(t)); walk(s.subtasks || []); });
    walk(detail?.steps ?? []);
    return [...seen];
  }, [board?.tasks, detail?.steps, detail?.task.style, isBotReport]);

  // Settings users + existing assignees, with you first.
  const people = useMemo(() => {
    const all = assigneeChoices(board);
    const self = board?.me.name?.trim();
    return self ? [self, ...all.filter((n) => n.toLowerCase() !== self.toLowerCase())] : all;
  }, [board]);
  const contentTypes = useMemo(() => [...new Set((board?.tasks ?? []).map((t) => t.content_type).filter(Boolean) as string[])].sort(), [board?.tasks]);
  // Styles already used on the board (not the internal Custom Page links), for the Style picker.
  const styles = useMemo(() => [...new Set((board?.tasks ?? []).map((t) => t.style).filter((v): v is string => Boolean(v) && !isLinkedStyle(v)))].sort(), [board?.tasks]);

  const copy = (text: string, label: string) => {
    void navigator.clipboard?.writeText(text).then(() => notify(`${label} copied`), () => notify(`Couldn't copy the ${label.toLowerCase()}`, "error"));
  };
  const link = `${window.location.origin}/task-management?task=${taskId}${path.length ? `&step=${encodeURIComponent(pathKey)}` : ""}`;

  if (isError && !savedDetail && taskId) {
    return (
      <WorkPopup {...presentation} depth={depth} crumbs={<span>Task #{taskId}</span>} title={<h2 className="tm-ttl">Couldn't open this task</h2>} kind={null}
        tabs={[]} activeTab="" onTab={() => undefined} onClose={onClose} ariaLabel="Task could not be loaded">
        <div className="tm-empty">It may have been deleted, or the connection dropped. <button type="button" className="tm-link" onClick={() => void refetch()}>Try again</button></div>
      </WorkPopup>
    );
  }

  if (!detail || !task || !me) {
    return (
      <WorkPopup {...presentation} depth={depth} crumbs={<span className="h-3 w-40 animate-pulse rounded bg-dark-bg3" />} kind={null}
        title={<span className="h-7 w-80 animate-pulse rounded bg-dark-bg3" />} tabs={[]} activeTab="" onTab={() => undefined}
        onClose={onClose} ariaLabel="Loading task">
        <div className="grid grid-cols-2 gap-4" aria-busy="true">{Array.from({ length: 8 }, (_, i) => <span key={i} className="h-8 animate-pulse rounded bg-dark-bg3" />)}</div>
      </WorkPopup>
    );
  }

  if (!record) {
    return (
      <WorkPopup {...presentation} depth={depth} crumbs={<span>{task.image_label}</span>} kind={null} title={<h2 className="tm-ttl">This subtask no longer exists</h2>}
        tabs={[]} activeTab="" onTab={() => undefined} onClose={onClose} ariaLabel="Subtask not found">
        <div className="tm-empty">Someone deleted or moved it. <button type="button" className="tm-link" onClick={() => onNavigate(depth - 1)}>Back</button></div>
      </WorkPopup>
    );
  }

  const canEdit = me.can_edit;
  const ownTask = peopleOf(task.assigned_user).some((n) => n.toLowerCase() === me.name.toLowerCase());
  const canFiles = canEdit || (!path.length && ownTask);
  const stepCounts = countSteps(record.steps);
  const ticks = record.checklist;
  const fileCount = path.length ? record.stepFiles.length : detail.files.source.length + detail.files.images.length + detail.files.videos.length;

  const counts: Partial<Record<BlockId, string | number | undefined>> = {
    steps: stepCounts.total ? `${stepCounts.done}/${stepCounts.total}` : undefined,
    checklist: ticks.length ? `${ticks.filter((t) => t.done).length}/${ticks.length}` : undefined,
    files: fileCount || undefined,
    tags: record.tags.length || undefined,
  };
  // Blocks written in Task Template › Customize: their own tab, or the top / bottom of a task's Overview.
  const custom = path.length ? [] : (appliedDesign().custom ?? []).filter((block) => !block.hidden);
  const customAt = (place: "top" | "bottom") => custom.filter((block) => block.place === place).map((block) => <CustomBlockView key={block.id} block={block} />);
  const customTab = (key: string) => custom.find((block) => block.place === "tab" && `custom:${block.id}` === key);
  const tabs: PopupTab[] = [
    ...tabItems.map((item) => ({ key: item.id, label: BLOCKS[item.id].label, icon: BLOCKS[item.id].icon, count: counts[item.id] })),
    ...custom.filter((block) => block.place === "tab").map((block) => ({ key: `custom:${block.id}`, label: block.title, icon: customIcon })),
  ];
  const activeTab: BlockId = embeddedTab ?? (tabItems.some((item) => item.id === tab) || customTab(tab) ? tab : "overview");
  const openChild = (child: Step) => onOpenPath([...path, child.id]);
  // A task's files, from the Files & Sheets tab and the Overview's little files area alike.
  const fileActions = {
    add: (url: string, id: string, kind: AssetKind = "source") => void run([{ target: "files", op: "add", kind, value: { url, id } }], "Link added"),
    remove: (asset: Asset) => setConfirm({ title: "Remove this file?", detail: `“${asset.name || "This file"}” is removed from the task. An admin can restore it from Settings › Recycle Bin.`, label: "Remove",
      run: () => void run([{ target: "files", op: "delete", id: asset.id }], "File removed") }),
    rename: (asset: Asset, name: string) => void run([{ target: "files", op: "update", id: asset.id, value: { name } }]),
  };

  const content = (id: BlockId): ReactNode => {
    switch (id) {
      case "overview":
        return (
          <>
            {customAt("top")}
            {path.length
              ? <StepOverview key={pathKey} step={step!} me={me} people={people} onUpdate={(value) => run([{ target: "steps", op: "update", path, value }])} />
              : <>
                  <TaskOverview key={taskId} task={task} me={me} lists={board?.lists ?? []} bots={board?.bots ?? []} groupTitle={groupTitle} people={people} contentTypes={contentTypes} styles={styles} onPatch={patch} guard={(proceed) => (onGuardDone ? onGuardDone(task, proceed) : proceed())}
                    onBoardStatus={(status, real) => void setTaskBoardStatus({ connectionKey, id: taskId, status_id: status.id, status: real }).unwrap().catch((error) => notify(errorMessage(error), "error"))} />
                  {/* Owner's Loom (23 Nov): half subtasks, half notes, then a little area for files. */}
                  <div className="tm-ov-split">
                    <OverviewSubtasks steps={record.steps} canEdit={canEdit} onOpen={openChild}
                      onToggle={(child) => void run([{ target: "steps", op: "update", path: [child.id], value: { done: !child.done } }])}
                      onAdd={(text) => void run([{ target: "steps", op: "add", path: [], value: { id: newClientId("s"), text } }])} />
                    <OverviewNotes key={taskId} task={task} canEdit={canEdit} onPatch={patch}
                      ask={(title, detail, action) => setConfirm({ title, detail, run: action })} />
                  </div>
                  <FilesMini files={detail.files} canEdit={canFiles} onAdd={fileActions.add} onRemove={fileActions.remove} onRename={fileActions.rename}
                    onSeeAll={tabItems.some((item) => item.id === "files") ? () => setTab("files") : undefined} />
                  {customAt("bottom")}
                </>}
            {inOverview.map((item) => (
              <section key={item.id} className="tm-tsec">
                <div className="tm-tsech">{BLOCKS[item.id].icon}<b className="font-medium">{BLOCKS[item.id].label}</b></div>
                {content(item.id)}
              </section>
            ))}
          </>
        );
      case "steps":
        return (
          <StepsTab steps={record.steps} canEdit={canEdit} groupColor={groupColor} people={people} onOpenStep={openChild} onOpenPath={(ids) => onOpenPath([...path, ...ids])}
            onAddChild={(ids, text, id) => void run([{ target: "steps", op: "add", path: [...path, ...ids], value: { id, text } }])}
            onAdd={(text, id, status) => void run([{ target: "steps", op: "add", path, value: { id, text, ...(status && status !== "Open" ? { status } : {}) } }])}
            onUpdate={(child, value) => void run([{ target: "steps", op: "update", path: [...path, child.id], value }])}
            onToggleDeep={(ids, done) => void run([{ target: "steps", op: "update", path: [...path, ...ids], value: { done } }])}
            onTag={(child, tag, add) => void run([{ target: "tags", op: add ? "add" : "delete", value: tag, step_path: [...path, child.id] }])}
            onBulkFields={(paths, fields) => void run(paths.map((ids) => ({ target: "steps" as const, op: "update" as const, path: [...path, ...ids], value: fields })), `${paths.length} ${paths.length === 1 ? "subtask" : "subtasks"} updated`)}
            onBulkTag={(paths, tag) => void run(paths.map((ids) => ({ target: "tags" as const, op: "add" as const, value: tag, step_path: [...path, ...ids] })), `Tag added to ${paths.length} ${paths.length === 1 ? "subtask" : "subtasks"}`)}
            onBulkDelete={(paths, done) => {
              // A subtask inside a selected one goes with its parent.
              const keys = new Set(paths.map((ids) => ids.join("/")));
              const tops = paths.filter((ids) => !ids.slice(0, -1).some((_, i) => keys.has(ids.slice(0, i + 1).join("/"))));
              setConfirm({
                title: `Delete ${paths.length} ${paths.length === 1 ? "subtask" : "subtasks"}?`, detail: "They and everything inside them will be removed. An admin can restore them from Settings › Recycle Bin.",
                run: () => { done(); void run(tops.map((ids) => ({ target: "steps" as const, op: "delete" as const, path: [...path, ...ids] })), "Subtasks deleted"); },
              });
            }}
            onCopyText={(text) => copy(text, "Subtasks")}
            onMove={(child, index) => void run([{ target: "steps", op: "move", path: [...path, child.id], index: Math.max(0, index) }])}
            onDelete={(child) => setConfirm({
              title: "Delete this subtask?", detail: `“${child.text}” and everything inside it will be removed. An admin can restore it from Settings › Recycle Bin.`,
              run: () => void run([{ target: "steps", op: "delete", path: [...path, child.id] }], "Subtask deleted"),
            })} />
        );
      case "tools": return <BotTools taskId={taskId} />;
      case "reports": return <RunReports taskId={taskId} />;
      case "report": return <WorkReports taskId={taskId} notify={notify} />;
      case "checklist":
        return (
          <ChecklistTab items={record.checklist} canEdit={canEdit}
            onToggle={(item) => void run([scoped({ target: "checklist", op: "update", id: item.id, value: { done: !item.done } })])}
            onAdd={(text, id) => void run([scoped({ target: "checklist", op: "add", value: { id, text } })])}
            onRename={(item, text) => void run([scoped({ target: "checklist", op: "update", id: item.id, value: { text } })])}
            onMove={(item, index) => void run([scoped({ target: "checklist", op: "move", id: item.id, index: Math.max(0, index) })])}
            onDelete={(item) => void run([scoped({ target: "checklist", op: "delete", id: item.id })])} />
        );
      case "files":
        return path.length
          ? <StepFilesTab files={record.stepFiles} canEdit={canEdit}
              onAdd={(url, id) => void run([scoped({ target: "files", op: "add", value: { url, id } })], "Link added")}
              onRemove={(file) => setConfirm({ title: "Remove this file?", detail: `“${file.name || "This file"}” is removed from the subtask. An admin can restore it from Settings › Recycle Bin.`, label: "Remove",
                run: () => void run([scoped({ target: "files", op: "delete", id: file.id })], "File removed") })}
              onRename={(file, name) => void run([scoped({ target: "files", op: "update", id: file.id, value: { name } })])} />
          : <TaskFilesTab files={detail.files} approvals={detail.approvals} canEdit={canFiles} canReview={canEdit}
              onAdd={(kind, url, id) => fileActions.add(url, id, kind)} onRemove={fileActions.remove} onRename={fileActions.rename}
              onApproval={(key, value) => void run([{ target: "approvals", op: "set", key, value }])}
              onApproveAll={(status) => void run([{ target: "approvals", op: "set_all", status }], `All work files marked ${status}`)} />;
      case "tags": {
        const localTags = (
          <TagsTab tags={record.tags} suggestions={tagSuggestions} canEdit={canEdit}
            onAdd={(tag) => void run([scoped({ target: "tags", op: "add", value: tag })])}
            onRemove={(tag) => void run([scoped({ target: "tags", op: "delete", value: tag })])} />
        );
        return !path.length || isBotReport
          ? <TaskSheetTags key={taskId} taskId={taskId} canEdit={canEdit && !isBotReport} initialTags={isBotReport ? [] : record.tags} />
          : localTags;
      }
      case "activity":
        return (
          <ActivityTab entries={activity}
            onEdit={(entry, body) => void editComment({ taskId, commentId: entry.id, body }).unwrap().catch((error) => notify(errorMessage(error), "error"))}
            onDelete={(entry) => setConfirm({
              title: "Delete this comment?", detail: "It is removed for everyone.",
              run: () => void deleteComment({ taskId, commentId: entry.id }).unwrap().catch((error) => notify(errorMessage(error), "error")),
            })} />
        );
      case "stepboard": return <StepBoardBlock steps={record.steps} onOpen={openChild} />;
      case "tree": return <TreeBlock steps={record.steps} onOpen={(childPath) => onOpenPath([...path, ...childPath])} />;
      case "path": return <PathBlock steps={record.steps} />;
      case "status": return <StatusBlock steps={record.steps} />;
      case "fresh": return <FreshBlock updatedAt={task.updated_at} />;
      case "pics": return <PicsBlock images={detail.files.images} preview={(asset) => <AssetPreview asset={asset} />} />;
      case "proof":
        return <ProofBlock files={detail.files} approvals={detail.approvals} canReview={canEdit} preview={(asset) => <AssetPreview asset={asset} />}
          onApproval={(key, value) => void run([{ target: "approvals", op: "set", key, value }], "Review saved")} />;
      default: {
        const block = customTab(id);
        return block ? <CustomBlockView block={block} framed={false} /> : null;
      }
    }
  };

  const deleteThis = () => {
    if (path.length) {
      setConfirm({
        title: "Delete this subtask?", detail: `“${step?.text}” and everything inside it will be removed. An admin can restore it from Settings › Recycle Bin.`,
        run: () => { void run([{ target: "steps", op: "delete", path }], "Subtask deleted").then((ok) => { if (ok) onNavigate(depth - 1); }); },
      });
    } else {
      setConfirm({ title: "Delete this task?", detail: "It is removed everywhere, including Task Sheet. An admin can restore it from Settings › Recycle Bin.", run: onDeleted });
    }
  };

  const headerMenu: MenuItem[] = [
    ...(!path.length && me.can_create && onDuplicate ? [{ label: "Duplicate", icon: <Copy size={14} />, onSelect: () => onDuplicate(taskId) }] : []),
    { label: "Copy link", icon: <Link2 size={14} />, onSelect: () => copy(link, "Link") },
    { label: "Copy ID", icon: <ClipboardCopy size={14} />, onSelect: () => copy(`#${task.id}`, "ID") },
    ...(!path.length && canEdit && lists.length ? [
      { separator: true as const }, { heading: "Move to list" },
      ...lists.filter((l) => l.title !== groupTitle).map((l) => ({ label: listLabel(l.title, lists), onSelect: () => void patch({ board_list: l.title }).then((ok) => { if (ok) notify(`Moved to ${listName(l.title)}`); }) })),
    ] : []),
    ...(canEdit ? [{ separator: true as const }, { label: path.length ? "Delete subtask" : "Delete task", icon: <Trash2 size={14} />, danger: true, onSelect: deleteThis }] : []),
  ];

  const crumbs = (
    <>
      <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: groupColor }} aria-hidden />{groupTitle}</span>
      {/* No task number here (owner's Loom); a subtask's trail leads back to its task by name. */}
      {path.length > 0 && <><span aria-hidden>›</span><button type="button" className="max-w-[220px] truncate" onClick={() => onNavigate(0)}>{task.image_label}</button></>}
      {path.map((id, index) => {
        const crumb = findStep(detail.steps, path.slice(0, index + 1));
        const last = index === path.length - 1;
        return (
          <span key={id} className="inline-flex items-center gap-1.5">
            <span aria-hidden>›</span>
            {last ? <span className="max-w-[220px] truncate">{crumb?.text}</span>
              : <button type="button" className="max-w-[220px] truncate" onClick={() => onNavigate(index + 1)}>{crumb?.text}</button>}
          </span>
        );
      })}
    </>
  );

  // Previous/next, as in ClickUp: a subtask moves among its parent's subtasks, a task among the listed tasks.
  const parentPath = path.slice(0, -1);
  const siblings = (path.length
    ? (parentPath.length ? findStep(detail.steps, parentPath)?.subtasks ?? [] : detail.steps).map((s) => s.id)
    : siblingTaskIds ?? []).map(String);
  const here = siblings.indexOf(path.length ? path[path.length - 1] : String(taskId));
  const moveTo = (offset: number) => {
    const id = siblings[here + offset];
    if (path.length) onOpenPath([...parentPath, id], activeTab);
    else onOpenTask?.(Number(id), activeTab);
  };
  const kindName = path.length ? "subtask" : "task";
  const siblingNav = here >= 0 && siblings.length > 1 && (path.length > 0 || onOpenTask) ? (
    <span className="flex shrink-0 items-center" role="group" aria-label={`Move between ${kindName}s`}>
      <button type="button" className="tm-ibtn sm" disabled={here === 0} onClick={() => moveTo(-1)} aria-label={`Previous ${kindName}`} title={`Previous ${kindName}`}><ChevronUp size={16} /></button>
      <button type="button" className="tm-ibtn sm" disabled={here === siblings.length - 1} onClick={() => moveTo(1)} aria-label={`Next ${kindName}`} title={`Next ${kindName}`}><ChevronDown size={16} /></button>
    </span>
  ) : null;

  const title = (
    <TitleInput key={`${taskId}:${pathKey}`} value={path.length ? step!.text : task.image_label} disabled={!canEdit} max={path.length ? 500 : 300}
      onSave={(text) => (path.length
        ? run([{ target: "steps", op: "update", path, value: { text } }])
        : patch({ label: text }))} />
  );

  return (
    <>
      <WorkPopup {...presentation} depth={Math.max(depth, path.length)} leading={siblingNav}
        crumbs={path.length ? crumbs : <>{crumbs}<ProvidedSignals itemKey={String(taskId)} name={task.image_label} /></>} title={title} review={{ kind: "task", label: "Task" }} ariaLabel={path.length ? `Step: ${step?.text}` : `Task: ${task.image_label}`}
        kind={path.length ? <span className="tm-pillbtn"><ListTodo size={13} />Subtask</span> : null}
        actions={<>
          <PanelButtons open={panel} setOpen={setPanel} />
          <RowMenu items={headerMenu} label="Task actions" alwaysVisible />
          {panel === "tabs" && <TabsPanel api={layoutApi} onClose={() => setPanel(null)} />}
          {panel === "add" && <AddBlockPanel api={layoutApi} onAdded={(id) => setTab(id)} onClose={() => setPanel(null)} />}
        </>}
        tabs={tabs} activeTab={activeTab} onTab={(key) => setTab(key as BlockId)} onClose={onClose}
        tabsEnd={<button type="button" data-panel-trigger className="tm-padd" aria-label="Add a block" title="Add a block" onClick={() => setPanel(panel === "add" ? null : "add")}><Plus size={15} /></button>}
        // A task's Overview has notes instead of a comment box (owner's Loom); its other tabs and every subtask keep it.
        footer={(activeTab !== "overview" || path.length > 0) && (taskId || (onEnsureTask && me.can_create)) ? <CommentBox onPost={async (body) => {
          try {
            const id = await ensureTask();
            if (!id) return false;
            await addComment({ id, body, step_id: pathKey, author: me.name }).unwrap();
            notify("Comment posted");
            // Show the new comment even if Activity was hidden or moved into Overview.
            const where = layoutApi.layout.find((item) => item.id === "activity");
            if (!embeddedTab) {
              if (where?.place === "overview" && !where.hidden) setTab("overview");
              else { if (where?.hidden) layoutApi.place("activity", "tab"); setTab("activity"); }
            }
            return true;
          } catch (error) {
            notify(errorMessage(error), "error");
            return false;
          }
        }} /> : undefined}>
        {embeddedTab && path.length > 0 && <div className="mb-4 space-y-3">
          <div className="tm-crumbs">{crumbs}</div>
          <div className="tm-ttop !p-0">{title}</div>
          <details className="rounded-lg border border-dark-border p-3"><summary className="cursor-pointer text-xs font-semibold text-dark-text2">Subtask details</summary>
            <StepOverview key={pathKey} step={step!} me={me} people={people} onUpdate={(value) => run([{ target: "steps", op: "update", path, value }])} />
          </details>
          <p className="text-xs text-dark-text3">The tabs above now show this subtask’s subtasks, rules, files and activity.</p>
        </div>}
        {content(activeTab)}
      </WorkPopup>
      {confirm && (
        <ConfirmDialog open title={confirm.title} detail={confirm.detail} confirmLabel={confirm.label ?? "Delete"} cancelLabel="Cancel" confirmVariant="solid" size="md"
          onCancel={() => setConfirm(null)} onConfirm={() => { const action = confirm.run; setConfirm(null); action(); }} />
      )}
    </>
  );
}

// ---------------------------------------------------------------- title
// ---------------------------------------------------------------- overview pieces
export function Field({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  // data-pf: Task Template › Customize can hide a detail for everyone (design.css).
  const pf = label.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
  return <><div className="tm-fk" data-pf={pf}>{icon}{label}</div><div className="tm-fv" data-pf={pf}>{children}</div></>;
}

/** Text that saves when you leave the box or press Enter, only if it changed. */
export function CommitInput({ value, onSave, disabled, placeholder, label, max }: {
  value: string; onSave: (text: string) => void; disabled?: boolean; placeholder?: string; label: string; max?: number;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input data-esc-local autoComplete="off" value={text} disabled={disabled} placeholder={placeholder} maxLength={max} aria-label={label}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => { if (text.trim() !== value) onSave(text.trim()); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") { e.nativeEvent.stopPropagation(); setText(value); }
      }} />
  );
}

/** Notes save themselves: shortly after typing stops, and when leaving the box. */
/** A long text that saves on its own; Audit uses it for its four long sheet fields. */
export function NotesBox({ value, disabled, onSave, label, title = "Notes", placeholder = "Add notes — anything the team should know about this. Saves on its own.", max = 20000, onTitle, onRemove }: {
  value: string; disabled: boolean; onSave: (text: string) => Promise<boolean>; label: string; title?: string; placeholder?: string; max?: number;
  /** Makes the title editable: the Overview's notes take any name ("if I want to put somebody's name"). */
  onTitle?: (title: string) => void;
  /** A delete button for this note. */
  onRemove?: () => void;
}) {
  const [text, setText] = useState(value);
  const [naming, setNaming] = useState(false);
  const [state, setState] = useState<SaveStateValue>("idle");
  const timer = useRef<number | undefined>(undefined);
  const focused = useRef(false);
  const latest = useRef(value);

  useEffect(() => {
    latest.current = value;
    if (!focused.current && timer.current === undefined) setText(value);
  }, [value]);

  const save = useCallback(async (next: string) => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (next === latest.current) return;
    setState("saving");
    const ok = await onSave(next);
    setState(ok ? "saved" : "error");
  }, [onSave]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <div className="flex flex-col gap-2">
      <div className="tm-sh">
        {onTitle && !disabled
          ? naming
            ? <InlineRename value={title} max={60} placeholder="Note name" onSave={(name) => { setNaming(false); onTitle(name); }} onCancel={() => setNaming(false)} />
            : <button type="button" className="tm-note-title" title="Click to rename" onClick={() => setNaming(true)}><b>{title}</b><Pencil size={12} aria-hidden /></button>
          : <b>{title}</b>}
        <SaveState state={state} />
        {!disabled && <span className={`tm-count ${text.length >= max ? "full" : ""}`} aria-live="polite">{text.length.toLocaleString()} / {max.toLocaleString()}</span>}
        {onRemove && !disabled && <button type="button" className="tm-ibtn sm" aria-label={`Delete ${title}`} title="Delete this note" onClick={onRemove}><Trash2 size={13} /></button>}</div>
      {!disabled && text.length >= max && <p className="tm-limit" role="alert">You've reached the {max.toLocaleString()}-character limit for {title.toLowerCase()}.</p>}
      <textarea data-esc-local className="tm-desc" value={text} disabled={disabled} aria-label={label} maxLength={max}
        placeholder={disabled ? `No ${title.toLowerCase()} yet.` : placeholder}
        onFocus={() => { focused.current = true; }}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => void save(next), 800);
        }}
        onBlur={() => { focused.current = false; void save(text); }}
        onKeyDown={(e) => { if (e.key === "Escape") { e.nativeEvent.stopPropagation(); e.currentTarget.blur(); } }} />
    </div>
  );
}

const DefaultPill = StatusPill;
function TaskStatusControl({ task, me, onPatch, onBoardStatus, guard }: { task: BoardTask; me: Me; onPatch: (changes: TaskPatch) => Promise<boolean>; onBoardStatus: (status: BoardStatus, real: string) => void; guard: (proceed: () => void) => void }) {
  const level = taskStatusLevel(task);
  const progress = task.progress ?? 0;
  const guarded = useRef(false);
  const statuses = useTaskStatuses(task);
  const { editLook } = useTaskLook();
  const footer = me.can_edit && editLook ? { label: "Edit statuses", onSelect: () => editLook("status", task) } : undefined;
  const home = statuses ? statusHome(task, statuses, level) : null;
  const StatusPill = ({ level: shown }: { level: string }) => (home ? <BoardStatusPill status={home} /> : <DefaultPill level={shown} />);
  if (statuses && home && me.can_status && (level !== COMPLETION_PENDING_STATUS || me.can_review)) {
    const pick = (id: string) => {
      const next = statuses.find((s) => s.id === id)!;
      if ((next.group === "done" || next.real === "Done" || next.list?.trim().toLowerCase() === "done") && !guarded.current) {
        guarded.current = true;
        guard(() => pick(id));
        guarded.current = false;
        return;
      }
      if (next.real) {
        const leaving = home.list ? { board_list: next.real === "Done" ? "DONE" : "TODO" } : {};
        void onPatch({ status: next.real === "review" ? statusPendingApproval(progress) : next.real, ...leaving });
        return;
      }
      if (next.list) {
        const toDone = next.list.trim().toLowerCase() === "done";
        void onPatch({ board_list: next.list, ...(toDone && level !== "Done" ? { status: "Done" } : !toDone && level === "Done" ? { status: "Working on it" } : {}) });
        return;
      }
      const base = baseStatusOf(next);
      onBoardStatus(next, base === "review" ? statusPendingApproval(progress) : base);
    };
    return <ChoiceMenu label="Status" value={home.id} options={statuses.map((s) => s.id)} footer={footer} onPick={pick} render={(id) => <BoardStatusPill status={statuses.find((s) => s.id === id) ?? home} />} />;
  }
  if (me.can_status && (level !== COMPLETION_PENDING_STATUS || me.can_review)) {
    return <ChoiceMenu label="Status" value={level} options={TASK_STATUS_OPTIONS as readonly string[]} footer={footer} onPick={(status) => { if (status === "Done") guard(() => void onPatch({ status })); else void onPatch({ status }); }} render={(s) => <DefaultPill level={s} />} />;
  }
  if (level === COMPLETION_PENDING_STATUS) {
    return (
      <span className="tm-row">
        <StatusPill level={level} />
        {me.can_review
          ? <><button type="button" className="tm-btn sm ok" onClick={() => void onPatch({ status: "Done" })}>Approve</button>
              <button type="button" className="tm-btn sm ghost" onClick={() => void onPatch({ status: statusReviewRejected(progress) })}>Send back</button></>
          : <button type="button" className="tm-btn sm ghost" onClick={() => void onPatch({ status: "Working on it" })}>Withdraw request</button>}
      </span>
    );
  }
  if (level !== "Done" && (me.role === "employee" || me.role === "manager")) {
    return (
      <span className="tm-row">
        <StatusPill level={level} />
        <button type="button" className="tm-btn sm ghost" title="A manager approves it before it shows as Done" onClick={() => guard(() => void onPatch({ status: statusPendingApproval(progress) }))}>Mark done</button>
      </span>
    );
  }
  return <StatusPill level={level} />;
}

/** Start / end / due with the same rules everywhere: an end or due date before the
 *  start is refused with a message instead of being saved. */
function DateFields({ start, end, due, disabled, showEnd, onSave }: {
  start: string; end?: string; due: string; disabled: boolean; showEnd: boolean;
  onSave: (changes: Record<string, string>) => void;
}) {
  const [error, setError] = useState("");
  const check = (field: "start_date" | "end_date" | "due_date", next: string) => {
    if (next && !/^\d{4}-\d{2}-\d{2}$/.test(next)) return;  // still being typed
    const s = field === "start_date" ? next : start;
    const e = field === "end_date" ? next : end ?? "";
    const d = field === "due_date" ? next : due;
    if (s && e && e < s) return setError("End date can't be before the start date.");
    if (s && d && d < s) return setError("Due date can't be before the start date.");
    setError("");
    onSave({ [field]: next });
  };
  const input = (field: "start_date" | "end_date" | "due_date", value: string, label: string, min?: string, max?: string) => (
    <input type="date" value={value} disabled={disabled} aria-label={label} min={min || "2000-01-01"} max={max || "2100-12-31"}
      onChange={(e) => check(field, e.target.value)} />
  );
  return (
    <>
      <Field icon={<CalendarDays size={15} />} label={showEnd ? "Start – End" : "Start date"}>
        {input("start_date", start, "Start date", undefined, (showEnd ? end : undefined) || due || undefined)}
        {showEnd && <><span className="tm-muted">–</span>{input("end_date", end ?? "", "End date", start || undefined)}</>}
      </Field>
      <Field icon={<CalendarDays size={15} />} label="Due date">{input("due_date", due, "Due date", start || undefined)}</Field>
      {error && <p className="tm-limit col-span-2" role="alert">{error}</p>}
    </>
  );
}

function TaskOverview({ task, me, lists, bots, groupTitle, people, contentTypes, styles, onPatch, onBoardStatus, guard }: {
  task: BoardTask; me: Me; lists: BoardResponse["lists"]; groupTitle: string; people: string[]; contentTypes: string[]; styles: string[];
  bots: NonNullable<BoardResponse["bots"]>;
  onPatch: (changes: TaskPatch) => Promise<boolean>; onBoardStatus: (status: BoardStatus, real: string) => void; guard: (proceed: () => void) => void;
}) {
  const canEdit = me.can_edit;
  const look = useTaskLook();
  // Owner's Loom (23 Nov): the left half is the task's own traffic lights; every field sits on the right.
  return (
    <>
      <div className="tm-fgrid2">
        <TrafficLights lights={task.traffic_lights ?? []} canEdit={canEdit} onChange={(next) => void onPatch({ traffic_lights: next })} />
        <div className="tm-fcol">
          <Field icon={<CircleDot size={15} />} label="Status"><TaskStatusControl task={task} me={me} onPatch={onPatch} onBoardStatus={onBoardStatus} guard={guard} /></Field>
          <Field icon={<User size={15} />} label="Assignee">
            <PersonMenu multiple value={task.assigned_user} people={people} disabled={!canEdit} onPick={(name) => void onPatch({ assigned_user: name })} />
          </Field>
          {(bots.length > 0 || task.bot_id) && <Field icon={<User size={15} />} label="Bot executor">
            <select aria-label="Bot executor" className="tm-input max-w-full" value={task.bot_id ?? ""}
              disabled={!canEdit || task.run?.state === "running" || task.run?.state === "blocked"}
              onChange={(event) => void onPatch({ bot_id: event.target.value })}>
              <option value="">No bot assigned</option>
              {task.bot_id && !bots.some(bot => bot.id === task.bot_id && bot.enabled !== false) && <option value={task.bot_id}>{task.bot_name ?? task.bot_id} (disabled)</option>}
              {bots.filter(bot => bot.enabled !== false).map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
            </select>
          </Field>}
          <Field icon={<Flag size={15} />} label="Priority">
            <TaskPriorityPicker task={task} disabled={!me.can_priority} canEditBoard={me.can_edit}
              onPick={(value) => (look.onPriority ? look.onPriority(task, value) : void onPatch({ priority: value }))} />
          </Field>
          <DateFields showEnd start={task.start_date ?? ""} end={task.end_date ?? ""} due={task.due_date ?? ""} disabled={!canEdit}
            onSave={(changes) => void onPatch(changes)} />
          <Field icon={<Layers size={15} />} label="List">
            <ChoiceMenu label="List" value={groupTitle} options={lists.map((l) => l.title)} disabled={!canEdit}
              onPick={(title) => void onPatch({ board_list: title })}
              render={(title) => <span className="tm-listopt"><span className="tm-sw" style={{ background: listColor(lists, title) }} aria-hidden />{listLabel(title, lists)}</span>} />
          </Field>
          <Field icon={<Palette size={15} />} label="Style">
            {isLinkedStyle(task.style)
              ? <span className="tm-cell" title={task.style ?? ""}>{styleLabel(task.style)}</span>
              : <ComboField label="Style" value={task.style ?? ""} options={styles} disabled={!me.can_style} placeholder="Choose or type a style" max={200}
                  onSave={(text) => void onPatch({ style: text })} />}
          </Field>
          <Field icon={<Clapperboard size={15} />} label="Content type">
            <ComboField label="Content type" value={task.content_type ?? ""} options={contentTypes} disabled={!canEdit} placeholder="Choose or type a content type" max={120}
              onSave={(text) => void onPatch({ content_type: text })} />
          </Field>
        </div>
      </div>
    </>
  );
}

/** Traffic lights cycle green → amber → red as they are added; the dot changes any of them. */
const LIGHT_COLORS = ["#00B884", "#FDAB3D", "#E5484D"];

/** The task's own traffic lights (owner's Loom): up to 8 coloured labels. The dot picks the
 *  colour, a click on the words changes what it says, × deletes it. Saved whole on each change. */
function TrafficLights({ lights, canEdit, onChange }: { lights: TrafficLight[]; canEdit: boolean; onChange: (next: TrafficLight[]) => void }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const set = (id: string, change: Partial<TrafficLight>) => onChange(lights.map((light) => (light.id === id ? { ...light, ...change } : light)));
  return (
    <section className="tm-lights" aria-label="Traffic lights">
      <div className="tm-sh"><b>Traffic lights</b><small>{lights.length} / {MAX_TRAFFIC_LIGHTS}</small></div>
      {lights.map((light) => (
        <div key={light.id} className="tm-light">
          <ColorDot color={light.color} label={`Colour of ${light.text}`} disabled={!canEdit} onPick={(color) => set(light.id, { color })} />
          {renaming === light.id
            ? <InlineRename value={light.text} max={60} placeholder="What it says" onSave={(text) => { setRenaming(null); set(light.id, { text }); }} onCancel={() => setRenaming(null)} />
            : <button type="button" className="tm-tt tm-steptitle tm-light-text" disabled={!canEdit} title={canEdit ? "Click to change what it says" : light.text}
                onClick={() => setRenaming(light.id)}>{light.text}</button>}
          {canEdit && <button type="button" className="tm-ibtn sm tm-light-x" aria-label={`Delete ${light.text}`} title="Delete this light"
            onClick={() => onChange(lights.filter((other) => other.id !== light.id))}><X size={13} /></button>}
        </div>
      ))}
      {!lights.length && <p className="tm-muted text-xs">{canEdit ? "Add a light for anything you want to see at a glance: green, amber or red, or any colour." : "No traffic lights yet."}</p>}
      {lights.length < MAX_TRAFFIC_LIGHTS
        ? <AddInput placeholder="Add a light: what it says, then Enter" disabled={!canEdit}
            validate={(text) => (text.length > 60 ? `Too long: ${text.length} characters. Keep it to 60 or fewer.` : null)}
            onAdd={(text) => onChange([...lights, { id: newClientId("tl"), text, color: LIGHT_COLORS[lights.length % LIGHT_COLORS.length] }])} />
        : canEdit && <p className="tm-muted text-xs">{MAX_TRAFFIC_LIGHTS} lights is the most a task can have.</p>}
    </section>
  );
}

/** The Overview's half for subtasks: tick one, open it, add more (the Subtasks tab keeps the full sheet). */
function OverviewSubtasks({ steps, canEdit, onOpen, onToggle, onAdd }: {
  steps: Step[]; canEdit: boolean; onOpen: (step: Step) => void; onToggle: (step: Step) => void; onAdd: (text: string) => void;
}) {
  const done = steps.filter((step) => stepStatus(step) === "Done").length;
  return (
    <section className="tm-ov-half" aria-label="Subtasks">
      <div className="tm-sh"><b>Subtasks</b>{steps.length > 0 && <small>{done} of {steps.length} done</small>}</div>
      {steps.length > 0 && (
        <div className="tm-ksublist">
          {steps.map((step) => {
            const isDone = stepStatus(step) === "Done";
            const kids = step.subtasks?.length ?? 0;
            return (
              <div key={step.id} className="tm-ksub">
                <button type="button" className={`tm-circ ${isDone ? "done" : ""}`} disabled={!canEdit}
                  aria-label={isDone ? `Mark ${step.text} not done` : `Mark ${step.text} done`} onClick={() => onToggle(step)}>{isDone && <Check size={10} strokeWidth={3} />}</button>
                <button type="button" className={`tm-ov-step ${isDone ? "tm-struck" : ""}`} title="Open this subtask" onClick={() => onOpen(step)}>{step.text}</button>
                {kids > 0 && <span className="tm-subn" title={`${kids} ${kids === 1 ? "subtask" : "subtasks"} inside`}><SubtaskIcon size={12} />{kids}</span>}
              </div>
            );
          })}
        </div>
      )}
      {!steps.length && !canEdit && <p className="tm-muted text-xs">No subtasks yet.</p>}
      {canEdit && <StepAdder compact onAdd={onAdd} />}
    </section>
  );
}

/** The Overview's half for notes: the main note (the task's description everywhere else) and up to
 *  nine more, each with a name of its own. A second box is there from the start; it saves once written in. */
function OverviewNotes({ task, canEdit, onPatch, ask }: {
  task: BoardTask; canEdit: boolean; onPatch: (changes: TaskPatch) => Promise<boolean>; ask: (title: string, detail: string, run: () => void) => void;
}) {
  const others = task.notes ?? [];
  // Saves build on the newest list, so two notes edited one after the other never undo each other.
  const latest = useRef(others);
  latest.current = others;
  const [draftId] = useState(() => newClientId("n"));
  const shown = others.length ? others : [{ id: draftId, title: "", body: "" }];
  const save = (next: TaskNote[]) => onPatch({ notes: next });
  const change = (id: string, edit: Partial<TaskNote>) => {
    const list = latest.current;
    return save(list.some((note) => note.id === id) ? list.map((note) => (note.id === id ? { ...note, ...edit } : note)) : [...list, { id, title: "", body: "", ...edit }]);
  };
  const remove = (note: TaskNote, name: string) => {
    const drop = () => void save(latest.current.filter((other) => other.id !== note.id));
    if (note.body.trim()) ask(`Delete “${name}”?`, "Its text is removed from this task for everyone.", drop);
    else drop();
  };
  return (
    <section className="tm-ov-notes" aria-label="Notes">
      <NotesBox label={task.note_title || "Notes"} title={task.note_title || "Notes"} value={task.note ?? ""} disabled={!canEdit}
        onSave={(note) => onPatch({ note })} onTitle={(name) => void onPatch({ note_title: name })} />
      {shown.map((note, index) => {
        const name = note.title || `Note ${index + 2}`;
        return (
          <NotesBox key={note.id} label={name} title={name} value={note.body} disabled={!canEdit} placeholder="Write anything. Saves on its own."
            onSave={(body) => change(note.id, { body })} onTitle={(title) => void change(note.id, { title })}
            onRemove={others.some((other) => other.id === note.id) ? () => remove(note, name) : undefined} />
        );
      })}
      {canEdit && others.length > 0 && others.length < MAX_NOTES - 1 && (
        <button type="button" className="tm-btn ghost sm self-start" onClick={() => void save([...latest.current, { id: newClientId("n"), title: "", body: "" }])}>
          <Plus size={14} />Add note</button>
      )}
    </section>
  );
}

function StepOverview({ step, me, people, onUpdate }: {
  step: Step; me: Me; people: string[]; onUpdate: (value: Record<string, unknown>) => Promise<boolean>;
}) {
  const canEdit = me.can_edit;
  return (
    <>
      <div className="tm-fgrid2">
        <div className="tm-fcol">
          <Field icon={<CircleDot size={15} />} label="Status">
            <ChoiceMenu label="Status" value={stepStatus(step)} options={STEP_STATUS_OPTIONS} disabled={!canEdit}
              onPick={(status) => void onUpdate({ status })} render={(s) => <StatusPill level={s} />} />
          </Field>
          <DateFields showEnd={false} start={step.start_date ?? ""} due={step.due_date ?? ""} disabled={!canEdit}
            onSave={(changes) => void onUpdate(changes)} />
        </div>
        <div className="tm-fcol">
          <Field icon={<User size={15} />} label="Assignee">
            <PersonMenu multiple value={step.assignee ?? null} people={people} disabled={!canEdit} onPick={(name) => void onUpdate({ assignee: name })} />
          </Field>
          <Field icon={<Flag size={15} />} label="Priority">
            <ChoiceMenu label="Priority" value={priorityChoice(step.priority ?? "")} options={PRIORITY_CHOICES} disabled={!canEdit}
              onPick={(p) => void onUpdate({ priority: priorityValue(p) })} render={(p) => <PriorityFlag value={p} />} />
          </Field>
        </div>
      </div>
      <NotesBox label="Subtask notes" value={step.notes ?? ""} disabled={!canEdit} onSave={(notes) => onUpdate({ notes })} />
    </>
  );
}
