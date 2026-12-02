import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import { PageOverlay } from "../../ui/PageOverlay";
import BodySkeleton from "../../loading/BodySkeleton";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronDown, Clock, Image as ImageIcon, Layers, Link2, Plus, RotateCcw, Save, Search, Sparkles, Upload, Video, X } from "lucide-react";
import type { DirectoryUser, FilterMeta, TaskPriority } from "../../../store/taskTrackerApi";
import { api } from "../../../lib/api";
import { cleanTaskPriorityText } from "../../../lib/taskTrackerText";
import { assetPreviewInfoFromUrl } from "../../workorders/assetPreview";

type WorkflowType = "hourly" | "custom" | "repeated" | "multi";
type ProgressValue = "Not Started" | "Working on it" | "In review" | "Done";
type UploadKind = "screenshot" | "video";

interface QueuedUpload { id: string; file: File; kind: UploadKind }
interface Props { meta: FilterMeta; onClose: () => void; onCreated: (taskId: number) => void; syncSopSheet?: boolean; initialDepartment?: string; initialWorkflow?: WorkflowType; canCreate?: boolean }

const WORKFLOWS: Array<{ type: WorkflowType; icon: typeof Clock; label: string; sub: string }> = [
  { type: "hourly", icon: Clock, label: "Hourly task", sub: "Set expected hours for a task" },
  { type: "custom", icon: Sparkles, label: "Custom task", sub: "Create a task for your department" },
  { type: "repeated", icon: RotateCcw, label: "Repeated task", sub: "Create a recurring task" },
  { type: "multi", icon: Layers, label: "Multi-output task", sub: "Set an output target for a task" },
];
const PRESETS = ["Review requirements", "Prepare deliverables", "Quality check", "Final review"];
const INPUT = "h-11 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 text-[13px] font-normal text-dark-text outline-none transition placeholder:text-dark-text2 focus:border-indigo-400 dark:border-dark-border2 dark:bg-dark-bg3";
const LABEL = "mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-dark-text2";

let cachedProductStyles: string[] | null = null;
let pendingProductStylesPromise: Promise<string[]> | null = null;

export async function preloadProductStyles(): Promise<string[]> {
  if (cachedProductStyles && cachedProductStyles.length > 0) {
    return cachedProductStyles;
  }
  if (!pendingProductStylesPromise) {
    pendingProductStylesPromise = (async () => {
      try {
        const response = (await api.getProducts({ page: "1", per_page: "3000" })) as {
          products?: Array<{ style_number?: string | number | null }>;
        };
        const list = uniqueSorted(
          (response.products || [])
            .map((item) => String(item.style_number || "").trim())
            .filter(Boolean)
        );
        if (list.length > 0) {
          cachedProductStyles = list;
        }
        return list;
      } catch (error) {
        console.warn("Could not load style options", error);
        return [];
      } finally {
        pendingProductStylesPromise = null;
      }
    })();
  }
  return pendingProductStylesPromise;
}

function tomorrowAtSix() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(18, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function dateOnly(value: string | null) { return value ? value.slice(0, 10) : null; }
function uniqueLinks(values: string[]) { return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean))); }
function toIsoDateTime(value: string) {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
function workOrderStatus(value: ProgressValue) {
  if (value === "Done") return "completed";
  if (value === "In review") return "pending_approval";
  if (value === "Not Started") return "open";
  return "in_progress";
}
function uniqueSorted(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

function isDirectVideoUrl(url: string) {
  return /\.(mp4|webm|ogg|mov|m4v)(\?|#|$)/i.test(url);
}
function QueuedUploadPreview({ upload, onRemove }: { upload: QueuedUpload; onRemove: () => void }) {
  const [previewUrl, setPreviewUrl] = useState("");

  useEffect(() => {
    const url = URL.createObjectURL(upload.file);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [upload.file]);

  const isVideo = upload.kind === "video";

  if (!previewUrl) {
    return (
      <span className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-dark-border2 dark:bg-dark-bg3 tdo-skeleton-surface tdo-skeleton-block" />
    );
  }

  return (
    <span className="group relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-dark-border2 dark:bg-dark-bg3" title={upload.file.name}>
      {isVideo ? (
        <div className="relative h-full w-full bg-slate-900">
          <video
            src={`${previewUrl}#t=0.001`}
            className="h-full w-full object-cover"
            muted
            preload="metadata"
          />
          <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black/20">
            <div className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-indigo-700 shadow-sm dark:bg-dark-bg2/90 dark:text-indigo-300">
              <Video className="h-3.5 w-3.5" />
            </div>
          </div>
        </div>
      ) : (
        <img
          src={previewUrl}
          alt={upload.file.name}
          className="h-full w-full object-cover"
        />
      )}
      <button type="button" onClick={onRemove} className="absolute inset-0 grid place-items-center bg-rose-600/80 text-white opacity-0 transition-opacity group-hover:opacity-100">
        <X className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}

function LinkMediaPreview({ kind, url, onRemove }: { kind: "image" | "video"; url: string; onRemove: () => void }) {
  const [fallbackIndex, setFallbackIndex] = useState(0);
  const info = assetPreviewInfoFromUrl(url, kind === "image" ? "Image link" : "Video link", kind);
  const thumbUrl = info.thumbUrls[fallbackIndex] || "";
  const showImage = !!thumbUrl;
  const directVideo = kind === "video" && isDirectVideoUrl(url) && !showImage;

  return (
    <span className="group relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-dark-border2 dark:bg-dark-bg3" title={url}>
      {showImage ? (
        <img
          src={thumbUrl}
          alt={`${kind} link preview`}
          className="h-full w-full object-cover"
          onError={() => setFallbackIndex((current) => current + 1)}
        />
      ) : directVideo ? (
        <video src={`${url}#t=0.001`} className="h-full w-full object-cover" muted preload="metadata" />
      ) : (
        <span className="flex h-full w-full items-center justify-center bg-indigo-50 text-indigo-500 dark:bg-indigo-500/10 dark:text-indigo-300">
          {kind === "image" ? <ImageIcon className="h-4 w-4" /> : <Video className="h-4 w-4" />}
        </span>
      )}
      {kind === "video" ? (
        <span className="pointer-events-none absolute inset-0 grid place-items-center bg-black/10">
          <span className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-indigo-700 shadow-sm dark:bg-dark-bg2/90 dark:text-indigo-300">
            <Video className="h-3.5 w-3.5" />
          </span>
        </span>
      ) : null}
      <button type="button" onClick={onRemove} className="absolute inset-0 grid place-items-center bg-rose-600/80 text-white opacity-0 transition-opacity group-hover:opacity-100">
        <X className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}
export default function CreateTaskModal({ meta, onClose, onCreated, initialDepartment = "", initialWorkflow = "hourly", canCreate = true }: Props) {
  const createAccess = useRef(canCreate);
  createAccess.current = canCreate;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (!canCreate) onClose(); }, [canCreate, onClose]);
  const [saving, setSaving] = useState(false);
  const submissionKey = useRef(crypto.randomUUID());
  const submitting = useRef(false);
  const [savedTask, setSavedTask] = useState<{ id: number; work_order_id: number } | null>(null);
  const uploadedIds = useRef(new Set<string>());
  const [workflow, setWorkflow] = useState<WorkflowType>(initialWorkflow);
  const [title, setTitle] = useState("");
  const [titleError, setTitleError] = useState(false);
  const [description, setDescription] = useState("");
  const [style, setStyle] = useState("");
  const [stylePickerOpen, setStylePickerOpen] = useState(false);
  const [styleSearch, setStyleSearch] = useState("");
  const [productStyles, setProductStyles] = useState<string[]>(() => cachedProductStyles || []);
  const [loadingStyles, setLoadingStyles] = useState<boolean>(!cachedProductStyles || cachedProductStyles.length === 0);
  const [fallbackDepartments, setFallbackDepartments] = useState<FilterMeta["departments"]>([]);
  const [fallbackAssignees, setFallbackAssignees] = useState<DirectoryUser[]>([]);
  const [departmentId, setDepartmentId] = useState<number | "ALL">("ALL");
  const [assigneeId, setAssigneeId] = useState<number | null>(null);
  const [assigneeName, setAssigneeName] = useState<string>("");
  const [deptAssigneeNames, setDeptAssigneeNames] = useState<string[]>([]);
  const [loadingAssignees, setLoadingAssignees] = useState<boolean>(false);
  const [assigneePickerOpen, setAssigneePickerOpen] = useState(false);
  const [assigneeSearch, setAssigneeSearch] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("Medium");
  const [progress, setProgress] = useState<ProgressValue>("Working on it");
  const [deadline, setDeadline] = useState(tomorrowAtSix());
  const [hours, setHours] = useState(6);
  const [occurrence, setOccurrence] = useState("Weekly");
  const [outputs, setOutputs] = useState(4);
  const [store, setStore] = useState("");
  const [process, setProcess] = useState("");
  const [system, setSystem] = useState("");
  
  const [imageLinks, setImageLinks] = useState<string[]>([]);
  const [videoLinks, setVideoLinks] = useState<string[]>([]);
  const [referenceLinks, setReferenceLinks] = useState<string[]>([]);
  const [imageInput, setImageInput] = useState("");
  const [videoInput, setVideoInput] = useState("");
  const [referenceInput, setReferenceInput] = useState("");
  const [uploads, setUploads] = useState<QueuedUpload[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [attaching, setAttaching] = useState(false);
  const stylePickerRef = useRef<HTMLDivElement | null>(null);
  const assigneePickerRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLInputElement | null>(null);
  const busy = saving || attaching;
  const close = useCallback(() => {
    if (savedTask) {
      window.dispatchEvent(new CustomEvent("refreshWorkOrders"));
      window.dispatchEvent(new CustomEvent("custom_tasks_updated", { detail: { workflow } }));
      onCreated(savedTask.id);
    } else onClose();
  }, [savedTask, workflow, onCreated, onClose]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("collapseSidebar"));
  }, []);

  const departments = useMemo(() => {
    const map = new Map<number, { id: number; name: string }>();
    fallbackDepartments.forEach((department) => {
      const id = Number(department.id);
      const name = String(department.name || "").trim();
      if (id && name) map.set(id, { id, name });
    });
    return Array.from(map.values());
  }, [fallbackDepartments]);
  const selectedDepartmentName = useMemo(() => {
    if (departmentId === "ALL") return "";
    return departments.find((d) => d.id === departmentId)?.name || "";
  }, [departments, departmentId]);

  const directoryAssignees = useMemo(() => {
    const map = new Map<number, DirectoryUser>();
    fallbackAssignees.forEach((user) => {
      const id = Number(user.id);
      const name = String(user.name || user.email || "").trim();
      if (id && name && Number(user.is_active ?? 1)) map.set(id, { ...user, id, name });
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [fallbackAssignees, meta.assignees]);

  useEffect(() => {
    if (!selectedDepartmentName) {
      setDeptAssigneeNames([]);
      return;
    }
    let cancelled = false;
    setLoadingAssignees(true);
    api.customTasks.departmentAssignees(selectedDepartmentName)
      .then((res) => {
        if (!cancelled && res?.assignees) {
          setDeptAssigneeNames(res.assignees);
        }
      })
      .catch((err) => {
        console.warn("Could not load department assignees", err);
      })
      .finally(() => {
        if (!cancelled) setLoadingAssignees(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDepartmentName]);

  useEffect(() => {
    setAssigneeId(null);
    setAssigneeName("");
    setAssigneeSearch("");
  }, [departmentId]);

  const departmentDirectoryUsers = useMemo(() => {
    if (departmentId === "ALL") return directoryAssignees;
    return directoryAssignees.filter((u) => u.department_id === departmentId);
  }, [directoryAssignees, departmentId]);

  const allDepartmentAssignees = useMemo(() => {
    const names = new Set<string>(departmentDirectoryUsers.map((user) => user.name).filter(Boolean));
    deptAssigneeNames.forEach((name) => {
      const normalized = String(name || "").trim();
      if (normalized) names.add(normalized);
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [departmentDirectoryUsers, deptAssigneeNames]);

  const visibleAssignees = useMemo(() => {
    const query = assigneeSearch.trim().toLowerCase();
    if (!query) return allDepartmentAssignees;
    return allDepartmentAssignees.filter((name) => name.toLowerCase().includes(query));
  }, [assigneeSearch, allDepartmentAssignees]);

  const selectedAssignee = useMemo(() => {
    if (assigneeId) {
      return departmentDirectoryUsers.find((user) => user.id === assigneeId) || null;
    }
    return null;
  }, [assigneeId, departmentDirectoryUsers]);
  const styles = useMemo(() => {
    const base = style && !productStyles.includes(style) ? [style, ...productStyles] : productStyles;
    return uniqueSorted(base);
  }, [productStyles, style]);
  const visibleStyles = useMemo(() => {
    const query = styleSearch.trim().toLowerCase();
    return query ? styles.filter((item) => item.toLowerCase().includes(query)) : styles;
  }, [styleSearch, styles]);
  

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [departmentRows, userRows] = await Promise.all([
          api.customTasks.departments().catch((err) => {
            console.warn("Could not load departments", err);
            return [];
          }),
          api.workOrders.assignees().catch(() => []),
        ]);
        if (cancelled) return;
        if (departmentRows.length) {
          setFallbackDepartments(departmentRows.map((department: any) => ({ id: Number(department.id), name: String(department.name || "") })).filter((department) => department.id && department.name));
          const initial = departmentRows.find(department => department.name === initialDepartment);
          if (initial) setDepartmentId(initial.id);
        }
        if (userRows.length) {
          setFallbackAssignees(userRows.map((user: any) => ({
            id: Number(user.id),
            name: String(user.name || user.username || user.email || ""),
            email: user.email || null,
            role: String(user.role || ""),
            department_id: user.department_id == null ? null : Number(user.department_id),
            is_active: user.is_active ? 1 : 0,
          })).filter((user) => user.id && user.name && user.is_active));
        }
      } catch (error) {
        console.warn("Error loading departments or assignees", error);
      }
    })();
    return () => { cancelled = true; };
  }, [meta.assignees.length, meta.departments.length]);
  useEffect(() => {
    let cancelled = false;
    if (cachedProductStyles && cachedProductStyles.length > 0) {
      setProductStyles(cachedProductStyles);
      setLoadingStyles(false);
      return;
    }
    setLoadingStyles(true);
    void preloadProductStyles().then((list) => {
      if (!cancelled) {
        setProductStyles(list);
        setLoadingStyles(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!stylePickerOpen) return;
    const onDown = (event: MouseEvent) => {
      if (stylePickerRef.current?.contains(event.target as Node)) return;
      setStylePickerOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [stylePickerOpen]);
  useEffect(() => {
    if (!assigneePickerOpen) return;
    const onDown = (event: MouseEvent) => {
      if (assigneePickerRef.current?.contains(event.target as Node)) return;
      setAssigneePickerOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [assigneePickerOpen]);
  useEffect(() => {
    const onEsc = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) close(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [busy, close]);
  useEffect(() => {
    if (assigneeId != null && !directoryAssignees.some((user) => user.id === assigneeId)) setAssigneeId(null);
  }, [assigneeId, directoryAssignees]);
  useEffect(() => {
    setAssigneeSearch("");
    setAssigneePickerOpen(false);
  }, [departmentId]);

  const addLink = (kind: "image" | "video" | "reference") => {
    const value = kind === "image" ? imageInput : kind === "video" ? videoInput : referenceInput;
    if (!value.trim()) return;
    if (kind === "image") { setImageLinks((current) => uniqueLinks([...current, value])); setImageInput(""); }
    if (kind === "video") { setVideoLinks((current) => uniqueLinks([...current, value])); setVideoInput(""); }
    if (kind === "reference") { setReferenceLinks((current) => uniqueLinks([...current, value])); setReferenceInput(""); }
  };
  const queueUploads = (files: FileList | null, kind: UploadKind) => {
    if (!files?.length) return;
    const next = Array.from(files).map((file) => ({ id: `${kind}-${file.name}-${file.lastModified}-${file.size}`, file, kind }));
    setUploads((current) => [...current, ...next.filter((item) => !current.some((existing) => existing.id === item.id))]);
  };
  const removeLink = (kind: "image" | "video" | "reference", link: string) => {
    if (kind === "image") setImageLinks((current) => current.filter((item) => item !== link));
    if (kind === "video") setVideoLinks((current) => current.filter((item) => item !== link));
    if (kind === "reference") setReferenceLinks((current) => current.filter((item) => item !== link));
  };
  const submit = async () => {
    if (!mounted.current || !createAccess.current || submitting.current) return;
    setErrors([]);
    if (!savedTask && title.trim().length < 3) { setTitleError(true); return; }
    if (!savedTask && departmentId === "ALL") { setErrors(["Select a department for this task."]); return; }
    if (!savedTask && workflow === "hourly" && hours <= 0) { setErrors(["Expected hours must be greater than zero."]); return; }
    submitting.current = true;
    setSaving(true);
    try {
      const created = savedTask ?? await api.customTasks.create({
        request_key: submissionKey.current, title: title.trim(), description: description.trim(),
        department_id: Number(departmentId), workflow, assignee_id: assigneeId,
        assignee_name: assigneeName || (assigneeId ? departmentDirectoryUsers.find(u => u.id === assigneeId)?.name : undefined),
        priority,
        status: workOrderStatus(progress), deadline: toIsoDateTime(deadline) ?? null,
        expected_hours: workflow === "hourly" ? hours : 0,
        recurrence: workflow === "repeated" ? occurrence : null,
        output_target: workflow === "multi" ? outputs : 0, style: style.trim(),
        tag_store: store.trim() || null, tag_process: process.trim() || null, tag_system: system.trim() || null,
        checklist: [], image_links: imageLinks, video_links: videoLinks, reference_links: referenceLinks,
      });
      if (!mounted.current || !createAccess.current) return;
      setSavedTask(created);
      window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
      setAttaching(true);
      const failed: string[] = [];
      for (const upload of uploads) {
        if (!mounted.current || !createAccess.current) return;
        if (uploadedIds.current.has(upload.id)) continue;
        try {
          await api.workOrders.uploadAttachment(created.work_order_id, upload.file, "assigned");
          uploadedIds.current.add(upload.id);
        } catch { failed.push(upload.file.name); }
      }
      if (!mounted.current || !createAccess.current) return;
      if (failed.length) {
        setErrors([`Task saved. These files could not be uploaded: ${failed.join(", ")}. Click Retry uploads to try again.`]);
        return;
      }
      window.dispatchEvent(new CustomEvent("workorder_created", { detail: { workOrderId: created.work_order_id } }));
      window.dispatchEvent(new CustomEvent("refreshWorkOrders"));
      window.dispatchEvent(new CustomEvent("custom_tasks_updated", { detail: { workflow } }));
      onCreated(created.id);
    } catch (err) {
      if (mounted.current && createAccess.current) setErrors([err instanceof Error ? err.message : "Could not create the task"]);
    } finally { if (mounted.current) { setAttaching(false); setSaving(false); } submitting.current = false; }
  };
  const chips = (kind: "image" | "video" | "reference", values: string[]) => values.length ? <div className="mt-2 flex flex-wrap gap-1.5">{values.map((v) => <span key={v} className="inline-flex max-w-full items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"><span className="max-w-[220px] truncate">{v}</span><button type="button" onClick={() => removeLink(kind, v)}><X className="h-3 w-3" /></button></span>)}</div> : null;
  const mediaPreviews = (kind: "image" | "video", values: string[]) => values.map((url) => <LinkMediaPreview key={url} kind={kind} url={url} onRemove={() => removeLink(kind, url)} />);

  return (
    <PageOverlay><div role="dialog" aria-modal="true" aria-label="Create task" style={{ left: 0, right: 0 }} className="tdo-dialog-scrim fixed inset-0 z-[10050] flex items-center justify-center p-4" onClick={busy ? undefined : close}>
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-[26px] border border-slate-200 bg-white shadow-[0_24px_80px_rgba(15,23,42,0.18)] dark:border-dark-border2 dark:bg-dark-bg2" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-dark-border2">
          <div><h3 className="text-sm font-semibold text-dark-text">Create task</h3><p className="text-[11px] font-normal text-dark-text2">Set task details, department, and assignee.</p></div>
          <button type="button" aria-label="Close create task" onClick={close} disabled={busy} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-dark-text3 dark:hover:bg-dark-bg3"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 overflow-y-auto bg-[#fcfcfd] p-4 dark:bg-dark-bg2">
          <div className="rounded-[24px] border border-slate-200 bg-white shadow-sm dark:border-dark-border2 dark:bg-dark-bg2">
            <div className="mb-5 flex gap-2 border-b border-slate-100 px-4 pb-3 pt-4 dark:border-white/10">
              <span className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-sm">Task details</span>
            </div>
            <div className="px-4 pb-5">
              {errors.length > 0 && <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"><div className="flex gap-2"><AlertTriangle className="h-4 w-4 shrink-0" /><ul className="list-inside list-disc">{errors.map((m) => <li key={m}>{m}</li>)}</ul></div></div>}
              <fieldset disabled={!canCreate || busy || !!savedTask} className="space-y-5 disabled:opacity-70">
                <div className="rounded-2xl border border-slate-200 p-4 dark:border-dark-border2"><div className={LABEL}>Task type</div><div role="radiogroup" aria-label="Task type" className="grid grid-cols-1 gap-3 lg:grid-cols-4">{WORKFLOWS.map((option) => { const Icon = option.icon; const active = workflow === option.type; return <button key={option.type} type="button" role="radio" aria-checked={active} onClick={() => setWorkflow(option.type)} className={`rounded-2xl border px-4 py-4 text-left transition-all ${active ? "border-indigo-500 bg-indigo-50 shadow-[0_0_0_1px_rgba(99,102,241,0.25)] dark:bg-indigo-500/10" : "border-slate-200 bg-white hover:border-slate-300 dark:border-dark-border2 dark:bg-dark-bg2"}`}><Icon className={`mb-3 h-4 w-4 ${active ? "text-indigo-600 dark:text-indigo-300" : "text-dark-text2"}`} /><div className="text-[13px] font-semibold text-dark-text">{option.label}</div><div className="mt-1 text-[11px] font-normal text-dark-text2">{option.sub}</div></button>; })}</div></div>
                <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_0.98fr]"><div className="space-y-4">
                  <div><label htmlFor="custom-task-title" className={LABEL}>Task name</label><input id="custom-task-title" value={title} onChange={(e) => { setTitle(e.target.value); setTitleError(false); }} placeholder="Enter a task name" className={`${INPUT} ${titleError ? "border-rose-400 focus:border-rose-500" : ""}`} autoFocus />{titleError && <p className="mt-1 text-[10px] font-semibold text-rose-500">Enter a task name with at least 3 characters.</p>}</div>
                                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <label className={LABEL}>Style</label>
                      <div ref={stylePickerRef} className="relative">
                        <button type="button" onClick={() => setStylePickerOpen((open) => !open)} className={`${INPUT} flex items-center justify-between hover:border-indigo-300`}>
                          <span className={`truncate ${style ? "" : "text-dark-text2"}`}>{style || "Select style"}</span>
                          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${stylePickerOpen ? "rotate-180" : ""}`} />
                        </button>
                        {stylePickerOpen && (
                          <div className="absolute left-0 top-full z-40 mt-2 w-full rounded-2xl border border-slate-200 bg-white p-2 shadow-2xl dark:border-dark-border2 dark:bg-dark-bg2">
                            <div className="relative mb-2">
                              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                              <input type="text" value={styleSearch} onChange={(event) => setStyleSearch(event.target.value)} placeholder="Search styles" className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 text-[13px] font-normal text-dark-text outline-none placeholder:text-dark-text2 focus:border-indigo-400 dark:border-dark-border2 dark:bg-dark-bg3" />
                            </div>
                            <div className="max-h-52 space-y-1 overflow-y-auto pr-1"><PageLoadingBoundary compact loading={!!(loadingStyles)} skeleton={<BodySkeleton name="styles" kind="list" rows={3} />}>{<>
                              {visibleStyles.map((item) => (
                                <button key={item} type="button" onClick={() => { setStyle(item); setStylePickerOpen(false); setStyleSearch(""); }} className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[13px] font-normal transition-colors ${style === item ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300" : "text-dark-text hover:bg-slate-50 dark:hover:bg-dark-bg3"}`}>
                                  <span className="truncate">{item}</span>
                                  {style === item ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                                </button>
                              ))}
                              {visibleStyles.length === 0 ? (
                                <div className="px-3 py-2 text-xs font-normal text-dark-text2">
                                  {<>{loadingStyles ? null : "No styles found."}</>}
                                </div>
                              ) : null}
                            </>}</PageLoadingBoundary></div>
                            {styleSearch.trim() && !styles.some((item) => item.toLowerCase() === styleSearch.trim().toLowerCase()) && (
                              <button type="button" onClick={() => { const customStyle = styleSearch.trim(); setStyle(customStyle); setStylePickerOpen(false); setStyleSearch(""); }} className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">
                                <Plus className="h-3.5 w-3.5" />
                                Use style "{styleSearch.trim()}"
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <div><label htmlFor="custom-task-department" className={LABEL}>Department</label><select id="custom-task-department" value={departmentId} onChange={(e) => { const next = e.target.value === "ALL" ? "ALL" : Number(e.target.value); setDepartmentId(next); setAssigneeId(null); setAssigneeName(""); }} className={INPUT}><option value="ALL">Select department</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
                  </div>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <label className={LABEL}>Assignee</label>
                      <div ref={assigneePickerRef} className="relative">
                        <button type="button" onClick={() => setAssigneePickerOpen((open) => !open)} className={`${INPUT} flex items-center justify-between hover:border-indigo-300`}>
                          <span className={`truncate ${assigneeName || selectedAssignee?.name ? "" : "text-dark-text2"}`}>{assigneeName || selectedAssignee?.name || "Unassigned"}</span>
                          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${assigneePickerOpen ? "rotate-180" : ""}`} />
                        </button>
                        {assigneePickerOpen && (
                          <div className="absolute left-0 top-full z-50 mt-2 w-full rounded-2xl border border-slate-200 bg-white p-2 shadow-2xl dark:border-dark-border2 dark:bg-dark-bg2">
                            <div className="relative mb-2">
                              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                              <input type="text" value={assigneeSearch} onChange={(event) => setAssigneeSearch(event.target.value)} placeholder="Search assignees" className="h-9 w-full rounded-lg border border-indigo-300 bg-white pl-8 pr-3 text-[13px] font-normal text-dark-text outline-none placeholder:text-dark-text2 focus:border-indigo-500 dark:border-indigo-500/50 dark:bg-dark-bg3" />
                            </div>
                            <div className="max-h-72 space-y-1 overflow-y-auto pr-1"><PageLoadingBoundary compact loading={!!(loadingAssignees)} skeleton={<BodySkeleton name="sheet assignees" kind="list" rows={3} avatar />}>{<>
                              <button type="button" onClick={() => { setAssigneeId(null); setAssigneeName(""); setAssigneePickerOpen(false); setAssigneeSearch(""); }} className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[13px] font-normal transition-colors ${!assigneeId && !assigneeName ? "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200" : "text-dark-text2 hover:bg-slate-50 dark:hover:bg-dark-bg3"}`}>
                                <span className="flex min-w-0 items-center gap-2">
                                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-slate-300 text-[10px] font-semibold text-dark-text2 dark:bg-dark-border2">—</span>
                                  <span className="truncate">Unassigned</span>
                                </span>
                                {!assigneeId && !assigneeName ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                              </button>
                              {visibleAssignees.map((name) => {
                                const initial = name.trim().charAt(0).toUpperCase() || "—";
                                const isSelected = (assigneeName && assigneeName.toLowerCase() === name.toLowerCase()) ||
                                  (assigneeId && departmentDirectoryUsers.find(u => u.id === assigneeId)?.name.toLowerCase() === name.toLowerCase());
                                return (
                                  <button key={name} type="button" onClick={() => {
                                    setAssigneeName(name);
                                    const matched = departmentDirectoryUsers.find(u => u.name.toLowerCase() === name.toLowerCase());
                                    setAssigneeId(matched ? matched.id : null);
                                    setAssigneePickerOpen(false);
                                    setAssigneeSearch("");
                                  }} className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[13px] font-normal transition-colors ${isSelected ? "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200" : "text-dark-text hover:bg-slate-50 dark:hover:bg-dark-bg3"}`}>
                                    <span className="flex min-w-0 items-center gap-2">
                                      <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-slate-300 text-[10px] font-semibold text-dark-text2 dark:bg-dark-border2">{initial}</span>
                                      <span className="truncate">{name}</span>
                                    </span>
                                    {isSelected ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                                  </button>
                                );
                              })}
                              {visibleAssignees.length === 0 ? (
                                <div className="px-3 py-3 text-center text-xs font-normal text-dark-text2">
                                  {<>{loadingAssignees ? null : assigneeSearch.trim() ? "No matching assignees." : "No assignees available for this department."}</>}
                                </div>
                              ) : null}
                            </>}</PageLoadingBoundary></div>
                          </div>
                        )}
                      </div>
                    </div>
                    <div><label className={LABEL}>Priority</label><select value={priority} onChange={(e) => setPriority(cleanTaskPriorityText(e.target.value))} className={INPUT}>{Array.from(new Set((meta.priorities.length ? meta.priorities : ["Low", "Medium", "High", "Urgent"]).map((p) => cleanTaskPriorityText(p)))).map((p) => <option key={p} value={p}>{p}</option>)}</select></div>
                  </div>
                  <div><label className={LABEL}>Status</label><select value={progress} onChange={(e) => setProgress(e.target.value as ProgressValue)} className={INPUT}><option value="Not Started">Not started</option><option value="Working on it">In progress</option><option>In review</option><option value="Done">Completed</option></select></div>
                  {workflow === "hourly" && <div className="grid grid-cols-1 gap-4 md:grid-cols-2"><div><label className={LABEL}>Expected hours</label><input type="number" min={1} value={hours} onChange={(e) => setHours(Number(e.target.value) || 1)} className={INPUT} /></div><div><label className={LABEL}>Due date</label><input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} className={INPUT} /></div></div>}
                  {workflow === "custom" && <div><label className={LABEL}>Due date</label><input type="date" value={dateOnly(deadline) || ""} onChange={(e) => setDeadline(`${e.target.value}T18:00`)} className={INPUT} /></div>}
                  {workflow === "repeated" && <div className="grid grid-cols-1 gap-4 md:grid-cols-2"><div><label className={LABEL}>Repeat frequency</label><select value={occurrence} onChange={(e) => setOccurrence(e.target.value)} className={INPUT}><option>Daily</option><option>Weekly</option><option>Biweekly</option><option>Monthly</option></select></div><div><label className={LABEL}>Start date</label><input type="date" value={dateOnly(deadline) || ""} onChange={(e) => setDeadline(`${e.target.value}T18:00`)} className={INPUT} /></div></div>}
                  {workflow === "multi" && <div className="grid grid-cols-1 gap-4 md:grid-cols-2"><div><label className={LABEL}>Output target</label><input type="number" min={2} value={outputs} onChange={(e) => setOutputs(Number(e.target.value) || 2)} className={INPUT} /></div><div><label className={LABEL}>Due date</label><input type="date" value={dateOnly(deadline) || ""} onChange={(e) => setDeadline(`${e.target.value}T18:00`)} className={INPUT} /></div></div>}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3"><div><label className={LABEL}>Store</label><input value={store} onChange={(e) => setStore(e.target.value)} list="task-store-options" placeholder="Enter store" className={INPUT} /><datalist id="task-store-options">{meta.tags.store.map((item) => <option key={item} value={item} />)}</datalist></div><div><label className={LABEL}>Process</label><input value={process} onChange={(e) => setProcess(e.target.value)} list="task-process-options" placeholder="Enter process" className={INPUT} /><datalist id="task-process-options">{meta.tags.process.map((item) => <option key={item} value={item} />)}</datalist></div><div><label className={LABEL}>System</label><input value={system} onChange={(e) => setSystem(e.target.value)} list="task-system-options" placeholder="Enter system" className={INPUT} /><datalist id="task-system-options">{meta.tags.system.map((item) => <option key={item} value={item} />)}</datalist></div></div>
                </div><div className="space-y-4">
                  <div><label className={LABEL}>Images</label><div className="mb-2 flex gap-2 overflow-x-auto pb-2"><button type="button" aria-label="Upload images" onClick={() => imageRef.current?.click()} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-dashed border-indigo-300 bg-white text-indigo-600 hover:bg-indigo-50 dark:border-indigo-500/40 dark:bg-dark-bg3 dark:text-indigo-300"><Plus className="h-4 w-4" /></button><input ref={imageRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { queueUploads(e.target.files, "screenshot"); e.target.value = ""; }} />{uploads.filter((u) => u.kind === "screenshot").map((u) => <QueuedUploadPreview key={u.id} upload={u} onRemove={() => setUploads((current) => current.filter((item) => item.id !== u.id))} />)}{mediaPreviews("image", imageLinks)}</div><label className={LABEL}>Image links</label><div className="flex items-center gap-2"><div className="relative flex-1"><ImageIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input value={imageInput} onChange={(e) => setImageInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink("image"); } }} placeholder="Paste an image link" className={`${INPUT} pl-10`} /></div><button type="button" onClick={() => addLink("image")} className="h-11 rounded-lg bg-indigo-100 px-4 text-xs font-semibold text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300">Add</button></div></div>
                  <div><label className={LABEL}>Videos</label><div className="mb-2 flex gap-2 overflow-x-auto pb-2"><button type="button" aria-label="Upload videos" onClick={() => videoRef.current?.click()} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-dashed border-indigo-300 bg-white text-indigo-600 hover:bg-indigo-50 dark:border-indigo-500/40 dark:bg-dark-bg3 dark:text-indigo-300"><Plus className="h-4 w-4" /></button><input ref={videoRef} type="file" accept="video/*" multiple className="hidden" onChange={(e) => { queueUploads(e.target.files, "video"); e.target.value = ""; }} />{uploads.filter((u) => u.kind === "video").map((u) => <QueuedUploadPreview key={u.id} upload={u} onRemove={() => setUploads((current) => current.filter((item) => item.id !== u.id))} />)}{mediaPreviews("video", videoLinks)}</div><label className={LABEL}>Video links</label><div className="flex items-center gap-2"><div className="relative flex-1"><Video className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input value={videoInput} onChange={(e) => setVideoInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink("video"); } }} placeholder="Paste a video link" className={`${INPUT} pl-10`} /></div><button type="button" onClick={() => addLink("video")} className="h-11 rounded-lg bg-indigo-100 px-4 text-xs font-semibold text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300">Add</button></div></div>
                  <div><label className={LABEL}>Reference links</label><div className="flex items-center gap-2"><div className="relative flex-1"><Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input value={referenceInput} onChange={(e) => setReferenceInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink("reference"); } }} placeholder="Paste a reference link" className={`${INPUT} pl-10`} /></div><button type="button" onClick={() => addLink("reference")} className="h-11 rounded-lg bg-indigo-100 px-4 text-xs font-semibold text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300">Add</button></div>{chips("reference", referenceLinks)}</div>
                </div></div><div className="grid grid-cols-1 gap-4 xl:col-span-2 xl:grid-cols-[1.08fr_1fr] xl:items-start"><div><label className={LABEL}>Description</label><textarea rows={8} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Describe the task and expected outcome" className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-[13px] font-normal text-dark-text outline-none transition placeholder:text-dark-text2 focus:border-indigo-400 dark:border-dark-border2 dark:bg-dark-bg3" /></div></div></fieldset>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-white px-6 py-3.5 dark:border-dark-border2 dark:bg-dark-bg2"><button type="button" onClick={close} disabled={busy} className="min-w-[84px] rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-dark-text2 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.04]">Cancel</button><button type="button" disabled={busy} aria-busy={busy} onClick={submit} className="inline-flex min-w-[170px] items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"><Check className="h-3.5 w-3.5" />{attaching ? "Uploading files..." : saving ? "Creating task..." : savedTask ? "Retry uploads" : "Create task"}</button></div>
          </div>
        </div>
      </div>
    </div></PageOverlay>
  );
}

