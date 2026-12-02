import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { api } from "../../lib/api";
import type { WorkOrderOut, SubtaskOut, AdminUserOut } from "../../types/workOrders";
import {
  Briefcase, Check, ChevronDown, ChevronRight, X, Trash2, ClipboardList, RefreshCw, Flag, Calendar, Plus, Link, Image as ImageIcon, Video, Paperclip, UploadCloud, FileText
} from "lucide-react";
import { WOStatusPicker, WOPriorityPicker, WOAssigneePicker, SubtaskDatePicker } from "./WOSelectors";
import TaskDurationSelect from "./TaskDurationSelect";
import ReAssignModal from "./ReAssignModal";

interface WorkOrderPanelProps {
  itemId: string; // e.g., styleNumber "1357" or SOP task name
  itemType: "product" | "returns" | "customer" | "collection" | "general" | "sop";
  initialDescription?: string;
  initialAssignee?: string;
  availableOwners?: string[];
  sopSubtasks?: any[];
  titlePrefix?: string; // e.g., "Product Task: "
  onUpdated?: () => void;
  bulkStyles?: string[];
  onStyleChange?: (style: string) => void;
  onClose?: () => void;
  version?: number;
  canEdit?: boolean;
}

export default function WorkOrderPanel({
  itemId,
  itemType,
  initialDescription = "",
  initialAssignee = "",
  availableOwners = [],
  sopSubtasks = [],
  titlePrefix = "Product Task: ",
  onUpdated,
  bulkStyles,
  onStyleChange,
  onClose,
  version,
  canEdit = true,
}: WorkOrderPanelProps) {
  const sourceScope = useMemo(() => ({}), [itemId, itemType]);
  const writeScope = useMemo(() => ({ sourceScope, canEdit }), [sourceScope, canEdit]);
  const liveScopeRef = useRef(writeScope);
  liveScopeRef.current = writeScope;
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const beginWrite = () => () => mountedRef.current && liveScopeRef.current === writeScope && writeScope.canEdit;

  const [workOrders, setWorkOrders] = useState<WorkOrderOut[]>([]);
  const [allUsers, setAllUsers] = useState<AdminUserOut[]>([]);
  const [loading, setLoading] = useState(true);

  // Form State
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDescription, setTaskDescription] = useState(initialDescription);
  const [priority, setPriority] = useState("medium");
  const [assigneeId, setAssigneeId] = useState<number | string | null>(null);
  const [status, setStatus] = useState("open");
  const [amountTarget, setAmountTarget] = useState("");
  const [amountUnit, setAmountUnit] = useState("units");
  const [deadlineDate, setDeadlineDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [styleDropdownOpen, setStyleDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  type AttachmentTab = "link" | "image" | "video" | "file";
  const [activeAttachTab, setActiveAttachTab] = useState<AttachmentTab>("link");
  const [workLinkInput, setWorkLinkInput] = useState("");
  const [imageLinkInput, setImageLinkInput] = useState("");
  const [videoLinkInput, setVideoLinkInput] = useState("");

  const [workLinks, setWorkLinks] = useState<string[]>([]);
  const [imageLinks, setImageLinks] = useState<string[]>([]);
  const [videoLinks, setVideoLinks] = useState<string[]>([]);
  const [uploads, setUploads] = useState<Array<{ id: string; file: File }>>([]);

  const handleAddWorkLink = () => {
    const trimmed = workLinkInput.trim();
    if (trimmed && !workLinks.includes(trimmed)) setWorkLinks(prev => [...prev, trimmed]);
    setWorkLinkInput("");
  };
  const handleRemoveWorkLink = (link: string) => setWorkLinks(prev => prev.filter(l => l !== link));

  const handleAddImageLink = () => {
    const trimmed = imageLinkInput.trim();
    if (trimmed && !imageLinks.includes(trimmed)) setImageLinks(prev => [...prev, trimmed]);
    setImageLinkInput("");
  };
  const handleRemoveImageLink = (link: string) => setImageLinks(prev => prev.filter(l => l !== link));

  const handleAddVideoLink = () => {
    const trimmed = videoLinkInput.trim();
    if (trimmed && !videoLinks.includes(trimmed)) setVideoLinks(prev => [...prev, trimmed]);
    setVideoLinkInput("");
  };
  const handleRemoveVideoLink = (link: string) => setVideoLinks(prev => prev.filter(l => l !== link));

  const handleFileUpload = (files: FileList | null) => {
    if (!files?.length) return;
    const newItems = Array.from(files).map(file => ({
      id: `file-${file.name}-${file.lastModified}-${file.size}`,
      file
    }));
    setUploads(prev => [...prev, ...newItems.filter(item => !prev.some(e => e.id === item.id))]);
  };
  const handleRemoveUpload = (id: string) => setUploads(prev => prev.filter(item => item.id !== id));

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setStyleDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  useEffect(() => {
    setTaskDescription(initialDescription);
  }, [initialDescription]);

  // Auto-select assignee from initialAssignee or description (e.g. Google Sheet owner)
  useEffect(() => {
    const ownerFromDesc = initialDescription.match(/^Assignee:\s*(.+)$/m)?.[1]?.trim();
    const targetOwner = (initialAssignee || ownerFromDesc || "").trim();
    if (!targetOwner || targetOwner === "Unassigned") return;

    const matched = allUsers.find(u =>
      ((u as any).name || u.username || "").toLowerCase() === targetOwner.toLowerCase()
    );

    if (matched) {
      setAssigneeId(matched.id as any);
    } else if (targetOwner) {
      setAllUsers(prev => {
        if (prev.some(u => ((u as any).name || u.username || "").toLowerCase() === targetOwner.toLowerCase())) return prev;
        return [...prev, { id: targetOwner, username: targetOwner, name: targetOwner, role: "employee" } as any];
      });
      setAssigneeId(targetOwner as any);
    }
  }, [initialAssignee, initialDescription, allUsers]);

  // Populate allUsers with available Google Sheet owners exclusively for SOP items
  useEffect(() => {
    if (!availableOwners || availableOwners.length === 0) return;
    const ownerUsers: any[] = availableOwners.map(ownerName => {
      const trimmed = ownerName.trim();
      return { id: trimmed, username: trimmed, name: trimmed, role: "employee" };
    });
    setAllUsers(ownerUsers);
  }, [availableOwners]);

  // List Card State
  const [expandedCardIds, setExpandedCardIds] = useState<Set<number>>(new Set());
  const [subtaskCache, setSubtaskCache] = useState<Record<number, SubtaskOut[]>>({});
  const [reAssignTarget, setReAssignTarget] = useState<WorkOrderOut | null>(null);
  const [woToDelete, setWoToDelete] = useState<WorkOrderOut | null>(null);
  const [addingSubtaskWoId, setAddingSubtaskWoId] = useState<number | null>(null);
  const [newSubTitle, setNewSubTitle] = useState("");

  useEffect(() => {
    setSubmitting(false);
    setSuccess(false);
    setLoading(false);
    if (!canEdit) {
      setReAssignTarget(null);
      setWoToDelete(null);
      setAddingSubtaskWoId(null);
    }
  }, [writeScope, canEdit]);

  const placeholderTitle = `${titlePrefix}${itemId}`;
  const itemLabel = itemType === "product" ? "style" : itemType === "sop" ? "SOP task" : itemType === "collection" ? "collection" : itemType === "customer" ? "customer" : itemType === "returns" ? "return" : "item";

  // Check if a work order matches the current style/item
  const workOrderMatchesItem = useCallback((workOrder: any, matchId: string) => {
    const normalizedMatch = String(matchId || "").trim().toLowerCase();
    if (!normalizedMatch) return false;

    const importedFrom = String(workOrder.imported_from || "").trim().toLowerCase();
    if (importedFrom === normalizedMatch) return true;

    const title = String(workOrder.title || "").trim().toLowerCase();
    const cleanTitle = title.replace(/^sop task:\s*/i, "").replace(/^product task:\s*/i, "");
    if (title === normalizedMatch || cleanTitle === normalizedMatch) return true;

    return false;
  }, []);

  // Fetch Work Orders and Users
  const loadData = useCallback(async (canContinue: () => boolean = () => true) => {
    const canRead = () => mountedRef.current && liveScopeRef.current.sourceScope === sourceScope && canContinue();
    if (!canRead()) return;
    setLoading(true);
    try {
      const [wos, users, visibilityRows] = await Promise.all([
        api.workOrders.list({}).catch(() => []),
        api.admin.users.list().catch(() => []),
        api.getVisibility().catch(() => []),
      ]);
      if (!canRead()) return;

      // Filter work orders that match this item
      let filteredWos = (wos || []).filter((w: any) => workOrderMatchesItem(w, itemId));

      const newCache: Record<number, SubtaskOut[]> = {};

      if (filteredWos.length === 0 && itemType === "sop" && itemId) {
        const convertedSubtasks: SubtaskOut[] = (sopSubtasks || []).map((st: any, idx: number) => ({
          id: st.sheet_row || idx + 1,
          work_order_id: 999000,
          title: st.subtask || st.title || "",
          is_completed: st.status?.done === true || st.status === "completed" || st.status === "done",
          assigned_to: null,
          assignee_name: st.owner || initialAssignee || "Unassigned",
          deadline: null,
          start_date: null,
          priority: st.priority || "medium",
          status: st.status?.status || (st.status?.done ? "completed" : "open"),
          created_at: new Date().toISOString(),
          completed_at: null,
          time_spent_minutes: 0,
          pending_reason: null,
        }));

        newCache[999000] = convertedSubtasks;

        const syntheticWo: WorkOrderOut = {
          id: 999000,
          title: itemId.startsWith("SOP Task:") ? itemId : `SOP Task: ${itemId}`,
          description: initialDescription || `SOP Task ${itemId}`,
          status: "open",
          priority: "medium",
          display_id: "SOP-001",
          imported_from: itemId,
          subtask_total: convertedSubtasks.length,
          subtask_completed: convertedSubtasks.filter(s => s.is_completed).length,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          assignees: initialAssignee ? [{ id: initialAssignee as any, name: initialAssignee, email: "" }] : [],
        } as any;
        filteredWos = [syntheticWo];
      }

      setWorkOrders(filteredWos);

      // Pre-fetch subtasks for real database Work Orders only (skipping syntheticWo 999000)
      const dbWos = filteredWos.filter((w: any) => w.id !== 999000);
      if (dbWos.length > 0) {
        const subtaskPromises = dbWos.map(async (wo: any) => {
          try {
            const subs = await api.workOrders.subtasks.list(wo.id);
            return { id: Number(wo.id), subs: subs as SubtaskOut[] };
          } catch {
            return { id: Number(wo.id), subs: [] as SubtaskOut[] };
          }
        });
        const subtaskResults = await Promise.all(subtaskPromises);
        if (!canRead()) return;
        subtaskResults.forEach(({ id, subs }) => {
          newCache[id] = subs;
        });
      }
      setSubtaskCache(prev => ({ ...prev, ...newCache }));

      // Filter assignable users based on section permission (or Google Sheet owners for SOP)
      if (itemType === "sop" && availableOwners.length > 0) {
        const ownerUsers: any[] = availableOwners.map(ownerName => {
          const trimmed = ownerName.trim();
          return { id: trimmed, username: trimmed, name: trimmed, role: "employee" };
        });
        setAllUsers(ownerUsers);
      } else {
        const targetSection = itemType === "product" ? "products" : itemType === "returns" ? "returns" : null;
        const sectionAccessMap = new Map(
          (visibilityRows as any[]).map((row: any) => [
            Number(row.user_id),
            targetSection ? row.sections?.[targetSection]?.can_view === true : true,
          ])
        );
        const filteredUsers = (users || []).filter((u: any) => {
          if (!u.is_active) return false;
          if (u.role === "admin") return true;
          return targetSection ? sectionAccessMap.get(Number(u.id)) === true : true;
        });

        setAllUsers(filteredUsers);
      }
    } catch (e: any) {
      if (canRead()) setError(e.message || "Failed to load task details");
    } finally {
      if (canRead()) setLoading(false);
    }
  }, [itemId, itemType, sourceScope, workOrderMatchesItem]);

  useEffect(() => {
    loadData();
  }, [loadData, version]);

  // Submit new Work Order
  const handleDispatch = async () => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    const titleToUse = taskTitle.trim() || placeholderTitle;
    setSubmitting(true);
    setError("");
    setSuccess(false);

    try {
      const finalDeadline = deadlineDate ? new Date(deadlineDate).toISOString() : new Date(Date.now() + 86400000).toISOString();

      const targetAmount = Number(amountTarget) || 0;
      const targetUnit = amountUnit.trim() || null;
      const createdWo = await api.workOrders.create({
        title: titleToUse,
        description: taskDescription.trim() || `Task associated with ${itemType} ${itemId}`,
        assignees: assigneeId && typeof assigneeId === "number" ? [assigneeId] : [],
        priority,
        deadline: finalDeadline,
        imported_from: itemId,
        amount_target: targetAmount,
        amount_done: 0,
        amount_unit: targetUnit,
      });
      if (!canContinue()) return;

      if (createdWo?.id && targetAmount > 0 && Number(createdWo.amount_target || 0) !== targetAmount) {
        await api.workOrders.update(createdWo.id, {
          amount_target: targetAmount,
          amount_done: 0,
          amount_unit: targetUnit,
        });
        if (!canContinue()) return;
      }

      // Update status if it's different from open
      if (createdWo?.id && status !== "open") {
        await api.workOrders.updateStatus(createdWo.id, { status });
        if (!canContinue()) return;
      }

      // Attach work / reference links
      const allRefLinks = [...workLinks];
      if (workLinkInput.trim() && !allRefLinks.includes(workLinkInput.trim())) allRefLinks.push(workLinkInput.trim());
      if (createdWo?.id && allRefLinks.length > 0) {
        for (const url of allRefLinks) {
          await api.workOrders.addAttachmentUrl(createdWo.id, url, "Reference link", "assigned").catch(() => {});
          if (!canContinue()) return;
        }
      }

      // Attach image links
      const allImageLinks = [...imageLinks];
      if (imageLinkInput.trim() && !allImageLinks.includes(imageLinkInput.trim())) allImageLinks.push(imageLinkInput.trim());
      if (createdWo?.id && allImageLinks.length > 0) {
        for (const url of allImageLinks) {
          await api.workOrders.addAttachmentUrl(createdWo.id, url, "Image link", "assigned").catch(() => {});
          if (!canContinue()) return;
        }
      }

      // Attach video links
      const allVideoLinks = [...videoLinks];
      if (videoLinkInput.trim() && !allVideoLinks.includes(videoLinkInput.trim())) allVideoLinks.push(videoLinkInput.trim());
      if (createdWo?.id && allVideoLinks.length > 0) {
        for (const url of allVideoLinks) {
          await api.workOrders.addAttachmentUrl(createdWo.id, url, "Video link", "assigned").catch(() => {});
          if (!canContinue()) return;
        }
      }

      // Upload files
      if (createdWo?.id && uploads.length > 0) {
        for (const item of uploads) {
          await api.workOrders.uploadAttachment(createdWo.id, item.file, "assigned").catch(() => {});
          if (!canContinue()) return;
        }
      }

      // If this is an SOP task dispatch, also append the task row to the Google Sheet
      if (itemType === "sop") {
        const assignedUser = allUsers.find(u => Number(u.id) === Number(assigneeId));
        await api.createSopTask({
          task: titleToUse.replace(/^SOP Task:\s*/i, ""),
          description: taskDescription.trim(),
          owner: (assignedUser as any)?.name || assignedUser?.username || "Unassigned",
          often: "Daily",
          length: "15 mins",
        }).catch(err => console.warn("Failed to append SOP row to Google Sheet:", err));
        if (!canContinue()) return;
      }

      setSuccess(true);
      window.dispatchEvent(new CustomEvent("refreshWorkOrders"));
      window.dispatchEvent(new CustomEvent("workorder_created"));
      window.dispatchEvent(new CustomEvent("task_tracker_updated"));
      setTaskTitle("");
      setTaskDescription(initialDescription);
      setAssigneeId(null);
      setPriority("medium");
      setStatus("open");
      setWorkLinkInput("");
      setImageLinkInput("");
      setVideoLinkInput("");
      setWorkLinks([]);
      setImageLinks([]);
      setVideoLinks([]);
      setUploads([]);

      setAmountTarget("");
      setAmountUnit("units");
      const nextDefaultDeadline = new Date();
      nextDefaultDeadline.setDate(nextDefaultDeadline.getDate() + 1);
      setDeadlineDate(nextDefaultDeadline.toISOString().slice(0, 10));

      setTimeout(() => { if (canContinue()) setSuccess(false); }, 2000);
      loadData(canContinue);
      onUpdated?.();
    } catch (e: any) {
      if (canContinue()) setError(e.message || "Failed to create task");
    } finally {
      if (canContinue()) setSubmitting(false);
    }
  };

  // Toggle Subtasks
  const toggleExpand = async (wo: WorkOrderOut) => {
    const id = wo.id;
    const willOpen = !expandedCardIds.has(id);
    setExpandedCardIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

    if (willOpen && !subtaskCache[id]) {
      try {
        const subs = await api.workOrders.subtasks.list(id);
        setSubtaskCache((prev) => ({ ...prev, [id]: subs }));
      } catch {
        setSubtaskCache((prev) => ({ ...prev, [id]: [] }));
      }
    }
  };

  const handleStatusChange = async (woId: number, nextStatus: string) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      await api.workOrders.updateStatus(woId, { status: nextStatus });
      if (!canContinue()) return;
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update status", err);
    }
  };

  const handlePriorityChange = async (woId: number, nextPriority: string) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      await api.workOrders.update(woId, { priority: nextPriority });
      if (!canContinue()) return;
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update priority", err);
    }
  };

  const handleAssigneeChange = async (woId: number, nextAssigneeId: number | string | null) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      if (woId === 999000) return;
      const numId = typeof nextAssigneeId === "number" ? nextAssigneeId : parseInt(String(nextAssigneeId), 10);
      await api.workOrders.update(woId, { assignees: isNaN(numId) ? [] : [numId] });
      if (!canContinue()) return;
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update assignee", err);
    }
  };


  const handleSubtaskStatusChange = async (woId: number, subtaskId: number, nextStatus: string) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      if (woId === 999000) return;
      await api.workOrders.subtasks.update(woId, subtaskId, { status: nextStatus });
      if (!canContinue()) return;
      const updated = await api.workOrders.subtasks.list(woId);
      if (!canContinue()) return;
      setSubtaskCache((prev) => ({ ...prev, [woId]: updated }));
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update subtask status", err);
    }
  };

  const handleSubtaskAssigneeChange = async (woId: number, subtaskId: number, nextAssigneeId: number | string | null) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      if (woId === 999000) return;
      const numId = typeof nextAssigneeId === "number" ? nextAssigneeId : parseInt(String(nextAssigneeId), 10);
      await api.workOrders.subtasks.update(woId, subtaskId, { assigned_to: isNaN(numId) ? null : numId });
      if (!canContinue()) return;
      const updated = await api.workOrders.subtasks.list(woId);
      if (!canContinue()) return;
      setSubtaskCache((prev) => ({ ...prev, [woId]: updated }));
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update subtask assignee", err);
    }
  };

  const handleSubtaskPriorityChange = async (woId: number, subtaskId: number, nextPriority: string) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      if (woId === 999000) return;
      await api.workOrders.subtasks.update(woId, subtaskId, { priority: nextPriority });
      if (!canContinue()) return;
      const updated = await api.workOrders.subtasks.list(woId);
      if (!canContinue()) return;
      setSubtaskCache((prev) => ({ ...prev, [woId]: updated }));
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update subtask priority", err);
    }
  };

  const handleSubtaskStartDateChange = async (woId: number, subtaskId: number, nextDate: string | null) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      if (woId === 999000) return;
      await api.workOrders.subtasks.update(woId, subtaskId, { start_date: nextDate });
      if (!canContinue()) return;
      const updated = await api.workOrders.subtasks.list(woId);
      if (!canContinue()) return;
      setSubtaskCache((prev) => ({ ...prev, [woId]: updated }));
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update subtask start date", err);
    }
  };

  const handleSubtaskDueDateChange = async (woId: number, subtaskId: number, nextDate: string | null) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      if (woId === 999000) return;
      await api.workOrders.subtasks.update(woId, subtaskId, { deadline: nextDate });
      if (!canContinue()) return;
      const updated = await api.workOrders.subtasks.list(woId);
      if (!canContinue()) return;
      setSubtaskCache((prev) => ({ ...prev, [woId]: updated }));
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update subtask due date", err);
    }
  };

  const handleSubtaskDurationChange = async (woId: number, subtaskId: number, minutes: number) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      if (woId === 999000) return;
      setSubtaskCache((prev) => ({
        ...prev,
        [woId]: (prev[woId] || []).map(sub => sub.id === subtaskId ? { ...sub, time_spent_minutes: minutes } : sub),
      }));
      await api.workOrders.subtasks.update(woId, subtaskId, { time_spent_minutes: minutes });
      if (!canContinue()) return;
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to update subtask duration", err);
    }
  };


  const targetAmountMetric = (wo: WorkOrderOut) => {
    const target = Number(wo.amount_target || 0);
    const done = Number(wo.amount_done || 0);
    const unit = wo.amount_unit || "units";
    const hasTarget = target > 0;
    return {
      percent: hasTarget ? Math.max(0, Math.min(100, Math.round((done / target) * 100))) : 0,
      done,
      target: hasTarget ? target : 0,
      pending: hasTarget ? Math.max(target - done, 0) : 0,
      unit,
      hasTarget,
    };
  };

  const subtaskAmountMetric = (subtaskDone = 0, subtaskTotal = 0) => {
    const done = Number(subtaskDone || 0);
    const total = Number(subtaskTotal || 0);
    return {
      percent: total > 0 ? Math.round((done / total) * 100) : 0,
      done,
      total,
      pending: Math.max(total - done, 0),
    };
  };
  const handleAddSubtask = async (woId: number) => {
    const canContinue = beginWrite();
    if (!canContinue() || !newSubTitle.trim()) return;
    try {
      await api.workOrders.subtasks.create(woId, {
        title: newSubTitle.trim(),
        status: "open",
        priority: "medium",
      });
      if (!canContinue()) return;
      const updated = await api.workOrders.subtasks.list(woId);
      if (!canContinue()) return;
      setSubtaskCache((prev) => ({ ...prev, [woId]: updated }));
      setNewSubTitle("");
      setAddingSubtaskWoId(null);
      loadData(canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to create subtask", err);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-dark-bg2 text-dark-text">
      <style>{`
        .wo-selectors-row button {
          min-height: 32px !important;
          justify-content: center !important;
        }
        .wo-selectors-row button.wo-style-trigger-btn {
          justify-content: space-between !important;
        }
        .wo-selectors-row button span {
          overflow: hidden !important;
          text-overflow: ellipsis !important;
          white-space: nowrap !important;
        }
      `}</style>
      {/* Title */}
      <div className="shrink-0 flex items-center justify-between border-b border-dark-border px-4 py-3">
        <div className="flex items-center gap-2">
          <ClipboardList size={16} className="text-indigo-400" />
          <span className="text-xs font-bold uppercase tracking-wider text-dark-text2 font-sans">Work</span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text transition-colors cursor-pointer"
            title="Close panel"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* Create Work Order Card */}
        {canEdit && (
        <div className="rounded-xl border border-dark-border bg-dark-bg/60 p-4 shadow-lg ring-1 ring-white/5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3 font-sans">
              Create Work Order
            </div>
            <div className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg px-2.5 text-[11px] font-semibold text-dark-text2">
              <Calendar size={12} className="text-indigo-300" />
              <span className="text-[9px] font-bold uppercase tracking-wider text-dark-text3">Due</span>
              <input
                type="date"
                value={deadlineDate}
                onChange={(e) => setDeadlineDate(e.target.value)}
                className="h-7 w-[112px] bg-transparent text-[11px] font-mono text-white outline-none"
              />
            </div>
          </div>

          {/* Task Name Input */}
          <input
            type="text"
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            placeholder={placeholderTitle}
            className="w-full bg-dark-bg border border-dark-border text-xs rounded-xl px-3.5 py-2.5 font-bold text-white placeholder-dark-text3/50 outline-none focus:border-indigo-500/50 mb-3 transition-colors"
          />

          {/* Description Textarea */}
          <div className="mb-3">
            <div className="text-[9px] font-bold uppercase tracking-wider text-dark-text3 mb-1 font-sans">
              Description
            </div>
            <textarea
              value={taskDescription}
              onChange={(e) => setTaskDescription(e.target.value)}
              placeholder="Task description..."
              className="w-full bg-dark-bg border border-dark-border text-xs rounded-xl px-3.5 py-2.5 font-medium text-white placeholder-dark-text3/50 outline-none focus:border-indigo-500/50 min-h-[80px] resize-y transition-colors custom-scrollbar"
            />
          </div>

          {/* Attachment Section: Link, Image, Video, File */}
          <div className="mb-3 rounded-xl border border-dark-border bg-dark-bg/40 p-3">
            <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-dark-text3 mb-2 font-sans">
              <span>Attachments ({workLinks.length + imageLinks.length + videoLinks.length + uploads.length})</span>
            </div>

            {/* Type selector tabs */}
            <div className="mb-2.5 flex items-center gap-1 overflow-x-auto pb-1 custom-scrollbar">
              <button
                type="button"
                data-record-subtab
                aria-pressed={activeAttachTab === "link"}
                onClick={() => setActiveAttachTab("link")}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-[10px] font-bold transition-all ${
                  activeAttachTab === "link" ? "bg-indigo-500/20 text-indigo-300 border border-indigo-500/35" : "bg-dark-bg3 text-dark-text3 hover:text-white border border-dark-border"
                }`}
              >
                <Link size={10} /> Link {workLinks.length > 0 && `(${workLinks.length})`}
              </button>
              <button
                type="button"
                data-record-subtab
                aria-pressed={activeAttachTab === "image"}
                onClick={() => setActiveAttachTab("image")}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-[10px] font-bold transition-all ${
                  activeAttachTab === "image" ? "bg-pink-500/20 text-pink-300 border border-pink-500/35" : "bg-dark-bg3 text-dark-text3 hover:text-white border border-dark-border"
                }`}
              >
                <ImageIcon size={10} /> Image {imageLinks.length > 0 && `(${imageLinks.length})`}
              </button>
              <button
                type="button"
                data-record-subtab
                aria-pressed={activeAttachTab === "video"}
                onClick={() => setActiveAttachTab("video")}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-[10px] font-bold transition-all ${
                  activeAttachTab === "video" ? "bg-amber-500/20 text-amber-300 border border-amber-500/35" : "bg-dark-bg3 text-dark-text3 hover:text-white border border-dark-border"
                }`}
              >
                <Video size={10} /> Video {videoLinks.length > 0 && `(${videoLinks.length})`}
              </button>
              <button
                type="button"
                data-record-subtab
                aria-pressed={activeAttachTab === "file"}
                onClick={() => setActiveAttachTab("file")}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-[10px] font-bold transition-all ${
                  activeAttachTab === "file" ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/35" : "bg-dark-bg3 text-dark-text3 hover:text-white border border-dark-border"
                }`}
              >
                <Paperclip size={10} /> File {uploads.length > 0 && `(${uploads.length})`}
              </button>
            </div>

            {/* Input area by active tab */}
            {activeAttachTab === "link" && (
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <input
                    type="url"
                    value={workLinkInput}
                    onChange={e => setWorkLinkInput(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleAddWorkLink(); } }}
                    placeholder="Paste Web/Drive/Doc Link URL..."
                    className="w-full bg-dark-bg border border-dark-border text-xs rounded-xl pl-8 pr-3 py-1.5 font-medium text-white placeholder-dark-text3/50 outline-none focus:border-indigo-500/50 transition-colors"
                  />
                  <Link size={12} className="absolute left-3 top-2 text-dark-text3" />
                </div>
                <button type="button" onClick={handleAddWorkLink} disabled={!workLinkInput.trim()} className="flex h-8 px-2.5 items-center justify-center gap-1 rounded-xl border border-indigo-500/30 bg-indigo-500/15 text-[11px] font-bold text-indigo-300 hover:bg-indigo-500/25 disabled:opacity-40 shrink-0 transition-colors">
                  <Plus size={11} /> Add
                </button>
              </div>
            )}

            {activeAttachTab === "image" && (
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <input
                    type="url"
                    value={imageLinkInput}
                    onChange={e => setImageLinkInput(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleAddImageLink(); } }}
                    placeholder="Paste Image URL (JPG, PNG, WebP...)"
                    className="w-full bg-dark-bg border border-dark-border text-xs rounded-xl pl-8 pr-3 py-1.5 font-medium text-white placeholder-dark-text3/50 outline-none focus:border-pink-500/50 transition-colors"
                  />
                  <ImageIcon size={12} className="absolute left-3 top-2 text-dark-text3" />
                </div>
                <button type="button" onClick={handleAddImageLink} disabled={!imageLinkInput.trim()} className="flex h-8 px-2.5 items-center justify-center gap-1 rounded-xl border border-pink-500/30 bg-pink-500/15 text-[11px] font-bold text-pink-300 hover:bg-pink-500/25 disabled:opacity-40 shrink-0 transition-colors">
                  <Plus size={11} /> Add
                </button>
              </div>
            )}

            {activeAttachTab === "video" && (
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <input
                    type="url"
                    value={videoLinkInput}
                    onChange={e => setVideoLinkInput(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleAddVideoLink(); } }}
                    placeholder="Paste Video URL (Loom, YouTube, MP4...)"
                    className="w-full bg-dark-bg border border-dark-border text-xs rounded-xl pl-8 pr-3 py-1.5 font-medium text-white placeholder-dark-text3/50 outline-none focus:border-amber-500/50 transition-colors"
                  />
                  <Video size={12} className="absolute left-3 top-2 text-dark-text3" />
                </div>
                <button type="button" onClick={handleAddVideoLink} disabled={!videoLinkInput.trim()} className="flex h-8 px-2.5 items-center justify-center gap-1 rounded-xl border border-amber-500/30 bg-amber-500/15 text-[11px] font-bold text-amber-300 hover:bg-amber-500/25 disabled:opacity-40 shrink-0 transition-colors">
                  <Plus size={11} /> Add
                </button>
              </div>
            )}

            {activeAttachTab === "file" && (
              <div>
                <label className="flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-bold text-emerald-300 hover:bg-emerald-500/20 transition-colors">
                  <UploadCloud size={14} /> Upload Images / Videos / Documents
                  <input type="file" multiple onChange={e => handleFileUpload(e.target.files)} className="hidden" />
                </label>
              </div>
            )}

            {/* Added Items Chips */}
            {(workLinks.length > 0 || imageLinks.length > 0 || videoLinks.length > 0 || uploads.length > 0) && (
              <div className="mt-2.5 flex flex-wrap gap-1.5 pt-2 border-t border-dark-border/60">
                {workLinks.map(link => (
                  <span key={link} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-indigo-500/25 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-200">
                    <Link size={10} className="shrink-0 text-indigo-400" />
                    <span className="max-w-[180px] truncate" title={link}>{link}</span>
                    <button type="button" onClick={() => handleRemoveWorkLink(link)} className="text-indigo-400 hover:text-indigo-200 transition-colors"><X size={10} /></button>
                  </span>
                ))}
                {imageLinks.map(link => (
                  <span key={link} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-pink-500/25 bg-pink-500/15 px-2 py-0.5 text-[10px] font-medium text-pink-200">
                    <ImageIcon size={10} className="shrink-0 text-pink-400" />
                    <span className="max-w-[180px] truncate" title={link}>{link}</span>
                    <button type="button" onClick={() => handleRemoveImageLink(link)} className="text-pink-400 hover:text-pink-200 transition-colors"><X size={10} /></button>
                  </span>
                ))}
                {videoLinks.map(link => (
                  <span key={link} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                    <Video size={10} className="shrink-0 text-amber-400" />
                    <span className="max-w-[180px] truncate" title={link}>{link}</span>
                    <button type="button" onClick={() => handleRemoveVideoLink(link)} className="text-amber-400 hover:text-amber-200 transition-colors"><X size={10} /></button>
                  </span>
                ))}
                {uploads.map(item => (
                  <span key={item.id} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-200">
                    <FileText size={10} className="shrink-0 text-emerald-400" />
                    <span className="max-w-[180px] truncate" title={item.file.name}>{item.file.name}</span>
                    <button type="button" onClick={() => handleRemoveUpload(item.id)} className="text-emerald-400 hover:text-emerald-200 transition-colors"><X size={10} /></button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Selectors Row: Priority, Assignee, Status, Style */}
          <div className="mb-4 flex flex-wrap items-center gap-2 wo-selectors-row">
            <div className="shrink-0">
              <WOPriorityPicker key={`WOPriorityPicker-0-${canEdit}`} disabled={!canEdit}
                value={priority}
                onChange={(val) => setPriority(val)}
                size="sm"
                variant="vivid"
                iconOnly
              />
            </div>
            <div className="shrink-0">
              <WOAssigneePicker key={`WOAssigneePicker-1-${canEdit}`} disabled={!canEdit}
                value={assigneeId}
                users={allUsers}
                onChange={(val, usr) => setAssigneeId(usr ? usr.id : null)}
                size="sm"
              />
            </div>
            <div className="shrink-0">
              <WOStatusPicker key={`WOStatusPicker-2-${canEdit}`} disabled={!canEdit}
                value={status}
                onChange={(val) => setStatus(val)}
                size="sm"
                variant="vivid"
              />
            </div>
            {bulkStyles && bulkStyles.length > 0 && (
              <div className="relative min-w-[92px] shrink-0" ref={dropdownRef}>
                {/* Trigger Button */}
                <button
                  type="button"
                  onClick={() => setStyleDropdownOpen(prev => !prev)}
                  className="wo-style-trigger-btn input-field flex h-8 w-full items-center justify-between px-2 text-left text-[11px] bg-dark-bg border border-dark-border text-dark-text2 rounded-lg font-medium outline-none focus:border-indigo-500/50 cursor-pointer"
                >
                  <span className="truncate">{itemId}</span>
                  <ChevronRight size={11} className={`shrink-0 text-dark-text3 transition-transform ${styleDropdownOpen ? "rotate-90" : ""}`} />
                </button>

                {/* Dropdown Options List Menu */}
                {styleDropdownOpen && (
                  <div className="absolute left-0 top-full z-50 mt-1 w-full min-w-[90px] rounded-lg border border-dark-border bg-dark-bg p-1 shadow-xl shadow-black/50">
                    <div className="custom-scrollbar max-h-[160px] overflow-y-auto space-y-0.5">
                      {bulkStyles.map((style) => {
                        const isSelected = style === itemId;
                        return (
                          <button
                            key={style}
                            type="button"
                            onClick={() => {
                              onStyleChange?.(style);
                              setStyleDropdownOpen(false);
                            }}
                            className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                              isSelected
                                ? "bg-indigo-500/20 text-indigo-100 font-bold"
                                : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"
                            }`}
                          >
                            <span className="truncate">{style}</span>
                            {isSelected && <Check size={10} className="text-indigo-400 shrink-0 ml-1" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>



          {/* Dispatch button */}
          <button
            type="button"
            onClick={handleDispatch}
            disabled={submitting}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-2.5 text-xs shadow-[0_0_15px_rgba(99,102,241,0.25)] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
           aria-busy={submitting}>
            {(
              <Briefcase size={13} />
            )}
            <span>Dispatch Task</span>
          {submitting && <span className="sr-only">Working…</span>}</button>

          {error && (
            <div className="mt-2.5 text-[10px] text-red-400 font-semibold">{error}</div>
          )}
          {success && (
            <div className="mt-2.5 text-[10px] text-emerald-400 font-semibold flex items-center gap-1">
              <Check size={12} /> Task created successfully!
            </div>
          )}
        </div>
        )}
        {/* Scrollable Tasks Progress list */}
        <div className="space-y-3">
          <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3 px-1 font-sans">
            Work Progress
          </div>

          {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Work Order Panel" kind="list" avatar rows={4} />}>{loading ? null : workOrders.length === 0 ? (
            <div className="rounded-xl border border-dashed border-dark-border px-4 py-8 text-center text-xs text-dark-text3 italic font-sans">
              No tasks active for this {itemLabel}
            </div>
          ) : (
            <div className="space-y-3.5">
              {workOrders.map((wo) => {
                const total = wo.subtask_total ?? 0;
                const done = wo.subtask_completed ?? 0;
                const progressPct = total > 0 ? Math.round((done / total) * 100) : 0;
                const isExpanded = expandedCardIds.has(wo.id);
                const primaryAssigneeId = wo.assignees && wo.assignees.length > 0 ? (wo.assignees[0].id || wo.assignees[0].name) : (initialAssignee || null);
                const primaryAssigneeName = wo.assignees && wo.assignees.length > 0 ? wo.assignees[0].name : (initialAssignee || "Unassigned");
                const avatarInit = primaryAssigneeName ? primaryAssigneeName.charAt(0).toUpperCase() : "?";
                const subs = subtaskCache[wo.id] || [];

                return (
                  <div
                    key={wo.id}
                    className="rounded-xl border border-dark-border bg-dark-bg px-3 py-3 space-y-2.5 shadow hover:border-dark-border2 transition-all relative overflow-hidden"
                  >
                    {/* Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h4 className="text-xs font-bold text-dark-text leading-tight truncate">
                          {wo.title}
                        </h4>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[10px] font-mono font-bold bg-dark-bg3 px-1.5 py-0.5 rounded text-dark-text3 border border-dark-border/40">
                          {wo.display_id}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (canEdit) setWoToDelete(wo);
                          }}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-dark-border text-dark-text3 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                          title="Delete Work Order"
                          disabled={!canEdit}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {/* Controls row: Assignee Picker left, Status Picker + Priority Picker right */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <WOAssigneePicker key={`WOAssigneePicker-3-${canEdit}`} disabled={!canEdit}
                          value={primaryAssigneeId}
                          users={allUsers}
                          onChange={(val, usr) => handleAssigneeChange(wo.id, usr ? usr.id : null)}
                          size="xs"
                          displayName={typeof primaryAssigneeId === "string" ? primaryAssigneeId : undefined}
                        />
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <WOStatusPicker key={`WOStatusPicker-4-${canEdit}`} disabled={!canEdit}
                          value={wo.status || "open"}
                          onChange={(val) => handleStatusChange(wo.id, val)}
                          size="xs"
                          variant="vivid"
                        />

                        {/* Read-only Priority Flag Badge (vivid style matching Image 2) */}
                        <WOPriorityPicker key={`WOPriorityPicker-5-${canEdit}`} disabled={!canEdit}
                          value={wo.priority || "medium"}
                          onChange={(val) => handlePriorityChange(wo.id, val)}
                          size="xs"
                          variant="vivid"
                          iconOnly
                        />
                      </div>
                    </div>
                    {/* Target and subtask progress summaries */}
                    {(() => {
                      const targetMetric = targetAmountMetric(wo);
                      const subtaskMetric = subtaskAmountMetric(done, total);
                      return (
                        <div className="space-y-2 rounded-lg border border-dark-border/40 bg-dark-bg3/35 px-2 py-2">
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2 text-[10px] font-bold">
                              <span className="text-emerald-300">Target {targetMetric.hasTarget ? `${targetMetric.percent}%` : "not set"}</span>
                              <span className="text-dark-text2">Completed {targetMetric.done}</span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-dark-bg">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-300"
                                style={{ width: `${targetMetric.hasTarget ? targetMetric.percent : 0}%` }}
                              />
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[9px] font-semibold text-dark-text3">
                              <span>{targetMetric.hasTarget ? `${targetMetric.done}/${targetMetric.target} ${targetMetric.unit}` : "No target"}</span>
                              <span>{targetMetric.hasTarget ? `Pending ${targetMetric.pending}` : "Pending -"}</span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 rounded-md border border-dark-border/40 bg-dark-bg/40 px-2 py-1.5 text-[9px] font-semibold text-dark-text3">
                            <span>Subtasks {subtaskMetric.done}/{subtaskMetric.total}</span>
                            <span>{subtaskMetric.percent}%</span>
                            <span>Pending {subtaskMetric.pending}</span>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Toggle Subtasks Button */}
                    <button
                      type="button"
                      onClick={() => toggleExpand(wo)}
                      className="w-full flex items-center gap-1 py-1 px-1.5 border-t border-dark-border/40 text-[10px] text-dark-text3 hover:text-dark-text2 hover:bg-dark-bg3/30 rounded transition-colors"
                    >
                      <ChevronRight
                        size={11}
                        className={`transition-transform duration-200 ${isExpanded ? "rotate-90" : ""}`}
                      />
                      {total > 0 ? (
                        <>
                          <span className="font-semibold">{total} subtask{total > 1 ? "s" : ""}</span>
                          <span>·</span>
                          <span>{done}/{total} done</span>
                        </>
                      ) : (
                        <span>Subtasks</span>
                      )}
                      <span className="ml-auto text-[9px] italic opacity-60">
                        {isExpanded ? "hide" : "view"}
                      </span>
                    </button>

                    {/* Expanded Subtask List */}
                    {isExpanded && (
                      <div className="pt-1.5 space-y-2 border-t border-dark-border/40">
                        {subs.length === 0 ? (
                          <div className="text-[10px] text-dark-text3 italic py-1 text-center">
                            No subtasks
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {subs.map((sub) => {
                              const isSubDone = sub.is_completed || sub.status === "completed" || sub.status === "done";
                              const subAssigneeId = sub.assigned_to ?? sub.assignee_name ?? (sub as any).assignees?.[0]?.id ?? null;
                              return (
                                <div
                                  key={sub.id}
                                  className="rounded-xl border border-dark-border/40 bg-dark-bg/60 p-2.5 space-y-2 shadow-sm"
                                >
                                  {/* Subtask Header: Checkbox + Subtask Title (left), Trash Delete Icon (right) */}
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 flex-1 min-w-0">
                                      <button
                                        type="button"
                                        disabled={!canEdit}
                                        onClick={async () => {
                                          const canContinue = beginWrite();
                                          if (!canContinue()) return;
                                          try {
                                            const nextVal = !isSubDone;
                                            const nextSt = nextVal ? "completed" : "open";
                                            await api.workOrders.subtasks.update(wo.id, sub.id, { is_completed: nextVal, status: nextSt });
                                            if (!canContinue()) return;
                                            const updated = await api.workOrders.subtasks.list(wo.id);
                                            if (!canContinue()) return;
                                            setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));

                                            const allDone = updated.length > 0 && updated.every(s => s.is_completed);
                                            let newWoStatus = wo.status;
                                            if (allDone) {
                                              newWoStatus = "completed";
                                            } else if (wo.status === "completed") {
                                              const anyDone = updated.some(s => s.is_completed);
                                              newWoStatus = anyDone ? "in_progress" : "open";
                                            }
                                            if (newWoStatus !== wo.status) {
                                              await api.workOrders.updateStatus(wo.id, { status: newWoStatus });
                                              if (!canContinue()) return;
                                            }

                                            loadData(canContinue);
                                            onUpdated?.();
                                          } catch (err) {
                                            if (!canContinue()) return;
                                            console.error("Failed to toggle subtask status", err);
                                          }
                                        }}
                                        className={`h-4 w-4 shrink-0 flex items-center justify-center rounded border transition-colors cursor-pointer ${
                                          isSubDone
                                            ? "bg-indigo-600 border-indigo-600 text-white animate-in zoom-in-50 duration-100"
                                            : "border-dark-border hover:border-indigo-400 text-transparent"
                                        }`}
                                      >
                                        <Check size={10} strokeWidth={3} />
                                      </button>
                                      <span
                                        className={`text-xs font-bold truncate ${
                                          isSubDone ? "line-through text-dark-text3" : "text-dark-text"
                                        }`}
                                      >
                                        {sub.title}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      disabled={!canEdit}
                                        onClick={async () => {
                                          const canContinue = beginWrite();
                                          if (!canContinue()) return;
                                        await api.workOrders.subtasks.delete(wo.id, sub.id);
                                        if (!canContinue()) return;
                                        const updated = await api.workOrders.subtasks.list(wo.id);
                                        if (!canContinue()) return;
                                        setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                        loadData(canContinue);
                                      }}
                                      className="text-dark-text3 hover:text-rose-400 p-1 rounded transition-colors shrink-0"
                                      title="Delete subtask"
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  </div>

                                  {/* Subtask Controls Row: Status Picker, Priority Picker, Assignee Picker */}
                                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                    <WOStatusPicker key={`WOStatusPicker-6-${canEdit}`} disabled={!canEdit}
                                      value={sub.status || "open"}
                                      onChange={(val) => handleSubtaskStatusChange(wo.id, sub.id, val)}
                                      size="xs"
                                      variant="subtle"
                                    />
                                    <WOPriorityPicker key={`WOPriorityPicker-7-${canEdit}`} disabled={!canEdit}
                                      value={sub.priority || "medium"}
                                      onChange={(val) => handleSubtaskPriorityChange(wo.id, sub.id, val)}
                                      size="xs"
                                      variant="vivid"
                                      iconOnly
                                    />
                                    <WOAssigneePicker key={`WOAssigneePicker-8-${canEdit}`} disabled={!canEdit}
                                      value={subAssigneeId}
                                      users={allUsers}
                                      onChange={(val, usr) => handleSubtaskAssigneeChange(wo.id, sub.id, usr ? usr.id : null)}
                                      size="xs"
                                      displayName={typeof subAssigneeId === "string" ? subAssigneeId : undefined}
                                    />
                                  </div>

                                  {/* Subtask Dates Row: Time, Start Date Picker, Due Date Picker */}
                                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                    <TaskDurationSelect key={`TaskDurationSelect-9-${canEdit}`}
                                      value={sub.time_spent_minutes}
                                      onChange={(minutes) => handleSubtaskDurationChange(wo.id, sub.id, minutes)}
                                      disabled={!canEdit || (wo.id === 999000)}
                                      size="xs"
                                    />
                                    <SubtaskDatePicker key={`SubtaskDatePicker-10-${canEdit}`} disabled={!canEdit}
                                      label="Start"
                                      value={sub.start_date}
                                      onChange={(val) => handleSubtaskStartDateChange(wo.id, sub.id, val)}
                                      size="xs"
                                    />
                                    <SubtaskDatePicker key={`SubtaskDatePicker-11-${canEdit}`} disabled={!canEdit}
                                      label="Due"
                                      value={sub.deadline}
                                      onChange={(val) => handleSubtaskDueDateChange(wo.id, sub.id, val)}
                                      size="xs"
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Add Subtask Quick Field */}
                        {canEdit && (addingSubtaskWoId === wo.id ? (
                          <div className="flex items-center gap-1.5 mt-1.5">
                            <input
                              type="text"
                              value={newSubTitle}
                              onChange={(e) => setNewSubTitle(e.target.value)}
                              placeholder="New subtask title..."
                              className="input-field h-7 text-[10px] flex-1"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleAddSubtask(wo.id);
                              }}
                            />
                            <button
                              type="button"
                              onClick={() => handleAddSubtask(wo.id)}
                              disabled={!newSubTitle.trim()}
                              className="px-2 py-1 rounded bg-indigo-600 text-white font-bold text-[9px] hover:bg-indigo-500 disabled:opacity-40"
                            >
                              Add
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setAddingSubtaskWoId(null);
                                setNewSubTitle("");
                              }}
                              className="px-1.5 py-1 text-dark-text3 text-[9px]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setAddingSubtaskWoId(wo.id);
                              setNewSubTitle("");
                            }}
                            className="w-full flex items-center justify-center gap-1 py-1 rounded border border-dashed border-dark-border text-[9px] text-dark-text3 hover:text-dark-text hover:bg-dark-bg3/30 transition-all font-semibold"
                          >
                            <Plus size={10} />
                            <span>Add Subtask</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Re-assign control button */}
                    <div className="pt-2 border-t border-dark-border/30">
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => canEdit && setReAssignTarget(wo)}
                        className="w-full text-center text-[10px] text-dark-text3 hover:text-indigo-400 font-semibold flex items-center justify-center gap-1 transition-colors"
                      >
                        <RefreshCw size={10} />
                        <span>Re-assign to someone</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}</PageLoadingBoundary>}
        </div>
      </div>

      {/* Re-assign Modal Trigger */}
      {canEdit && reAssignTarget && (
        <ReAssignModal
          workOrder={reAssignTarget}
          onClose={() => setReAssignTarget(null)}
          onSuccess={() => {
            setReAssignTarget(null);
            loadData();
            onUpdated?.();
          }}
        />
      )}

      {/* Custom In-App Confirmation Modal */}
      {canEdit && woToDelete && createPortal(
        <div className="fixed inset-0 z-[10060] flex items-center justify-center p-4">
          <div className="tdo-dialog-scrim absolute inset-0" onClick={() => setWoToDelete(null)} aria-hidden />
          <div className="relative w-full max-w-sm rounded-2xl border border-dark-border bg-dark-bg2 p-5 shadow-2xl space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3 border-b border-dark-border pb-3">
              <div className="p-2 rounded-xl bg-rose-500/10 text-rose-400 border border-rose-500/20">
                <Trash2 size={18} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-dark-text">Delete Work Order</h3>
                <p className="text-[11px] text-dark-text3">This action cannot be undone.</p>
              </div>
            </div>

            <p className="text-xs text-dark-text2 leading-relaxed">
              Are you sure you want to delete <span className="font-bold text-white">"{woToDelete.title}"</span> ({woToDelete.display_id})?
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-dark-border">
              <button
                type="button"
                onClick={() => setWoToDelete(null)}
                className="rounded-lg border border-dark-border px-3.5 py-1.5 text-xs font-semibold text-dark-text3 hover:text-white hover:bg-dark-bg3 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!canEdit}
                                        onClick={async () => {
                                          const canContinue = beginWrite();
                                          if (!canContinue()) return;
                  const targetId = (woToDelete as any).sqlid || woToDelete.id;
                  setWoToDelete(null);
                  if (targetId === 999000) {
                    setWorkOrders(prev => prev.filter(w => w.id !== 999000));
                    return;
                  }
                  try {
                    await api.workOrders.delete(Number(targetId));
                    if (!canContinue()) return;
                    setWorkOrders(prev => prev.filter(w => (w as any).sqlid !== targetId && w.id !== targetId));
                    onUpdated?.();
                  } catch (err) {
                    if (!canContinue()) return;
                    console.error("Failed to delete work order", err);
                  }
                }}
                className="rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-rose-500 shadow-md shadow-rose-600/20 transition-all"
              >
                Delete Task
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
