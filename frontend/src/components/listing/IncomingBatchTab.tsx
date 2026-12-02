import ColorableTable from "../table/ColorableTable";
import { PageOverlay } from "../ui/PageOverlay";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ViewSwitch } from "../task_management/ui";
import IncomingBatchHealth from "./IncomingBatchHealth";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Edit2,
  Eye,
  FileSpreadsheet,
  ListChecks,
  Plus,
  Search,
  Shield,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import {
  buildIncomingStages,
  dummyIncomingBatches,
  incomingDestinations,
  incomingEmployees,
  incomingVendors,
  type IncomingBatch,
  type IncomingBatchPriority,
  type IncomingBatchStage,
  type IncomingBatchStatus,
} from "../../data/incomingBatches";

type DetailTab = "operator" | "manager" | "me";

type BatchDraft = {
  name: string;
  vendor: string;
  destination: string;
  owner: string;
  totalItems: string;
  priority: IncomingBatchPriority;
  eta: string;
  notes: string;
};

const emptyDraft: BatchDraft = {
  name: "",
  vendor: incomingVendors[0],
  destination: incomingDestinations[0],
  owner: incomingEmployees[0].name,
  totalItems: "20",
  priority: "Medium",
  eta: "2026-08-24",
  notes: "",
};

const priorityClass: Record<IncomingBatchPriority, string> = {
  Low: "border-slate-500/30 bg-slate-500/10 text-slate-300",
  Medium: "border-sky-500/30 bg-sky-500/10 text-sky-300",
  High: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  Urgent: "border-pink-500/40 bg-pink-500/10 text-pink-300",
};

const statusClass: Record<IncomingBatchStatus, string> = {
  Active: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
  Stuck: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  Exception: "border-red-500/35 bg-red-500/10 text-red-300",
  Completed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
};

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "-";
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "-";
  return date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function progressFor(batch: IncomingBatch) {
  const completed = batch.stages.filter(stage => stage.status === "completed").length;
  return {
    completed,
    total: batch.stages.length,
    percent: Math.round((completed / Math.max(1, batch.stages.length)) * 100),
  };
}

function currentStage(batch: IncomingBatch) {
  return batch.stages.find(stage => stage.status === "active" || stage.status === "stuck") || batch.stages[batch.stages.length - 1];
}

function nextBatchId(batches: IncomingBatch[]) {
  const maxId = batches.reduce((max, batch) => {
    const numeric = Number(batch.id.replace(/\D/g, ""));
    return Number.isFinite(numeric) ? Math.max(max, numeric) : max;
  }, 1000);
  return `NEW-${maxId + 1}`;
}

interface IncomingBatchTabProps {
  canViewDetails?: boolean;
  canCreate?: boolean;
  canEdit?: boolean;
  canViewOperator?: boolean;
  canViewManager?: boolean;
  canViewMe?: boolean;
}

export default function IncomingBatchTab({ canViewDetails = true, canCreate = true, canEdit = true, canViewOperator = true, canViewManager = true, canViewMe = true }: IncomingBatchTabProps = {}) {
  const allowedViews = (["operator", "manager", "me"] as const).filter(view => view === "operator" ? canViewOperator : view === "manager" ? canViewManager : canViewMe);
  const [view, setView] = useState<"health" | "classic">("health");
  const [batches, setBatches] = useState<IncomingBatch[]>(dummyIncomingBatches);
  const [search, setSearch] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState<BatchDraft>(emptyDraft);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [modalBatchIds, setModalBatchIds] = useState<string[]>([]);
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);
  const [requestedDetailTab, setDetailTab] = useState<DetailTab>("operator");
  const detailTab = allowedViews.includes(requestedDetailTab) ? requestedDetailTab : allowedViews[0];
  const [accessDropdownOpen, setAccessDropdownOpen] = useState(false);
  const [accessSelectedUsers, setAccessSelectedUsers] = useState<Record<string, boolean>>({});
  const [accessCanView, setAccessCanView] = useState(true);
  const [accessCanEdit, setAccessCanEdit] = useState(false);
  const [accessSaved, setAccessSaved] = useState(false);

  useEffect(() => {
    if (!canViewDetails) {
      setModalBatchIds([]);
      setExpandedBatchId(null);
    }
    if (!canCreate) setCreateOpen(false);
    if (!canEdit || !canViewDetails) setAccessDropdownOpen(false);
  }, [canViewDetails, canCreate, canEdit]);

  const modalBatches = useMemo(
    () => modalBatchIds.map(id => batches.find(batch => batch.id === id)).filter(Boolean) as IncomingBatch[],
    [batches, modalBatchIds],
  );

  const stats = useMemo(() => {
    const completedToday = batches.filter(batch => {
      if (batch.status !== "Completed") return false;
      return new Date(batch.updatedAt).toDateString() === new Date().toDateString();
    }).length;

    return {
      total: batches.length,
      active: batches.filter(batch => batch.status === "Active").length,
      exceptions: batches.reduce((total, batch) => total + batch.exceptions.filter(item => item.status === "Open").length, 0),
      completedToday,
    };
  }, [batches]);

  const filteredBatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return batches.filter(batch => {
      if (q) {
        const text = `${batch.id} ${batch.name} ${batch.vendor} ${batch.destination} ${batch.owner}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      if (ownerFilter && batch.owner !== ownerFilter) return false;
      if (statusFilter && batch.status !== statusFilter) return false;
      if (stageFilter && currentStage(batch)?.id !== stageFilter) return false;
      return true;
    });
  }, [batches, ownerFilter, search, stageFilter, statusFilter]);

  const selectedAccessCount = Object.values(accessSelectedUsers).filter(Boolean).length;

  const healthOpen = useCallback((batch: IncomingBatch) => openBatchModal([batch.id]), [canViewDetails]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateBatch = (batchId: string, updater: (batch: IncomingBatch) => IncomingBatch) => {
    if (!canViewDetails || !canEdit || !canViewOperator) return;
    setBatches(prev => prev.map(batch => batch.id === batchId ? updater(batch) : batch));
  };

  const openBatchModal = (ids: string[]) => {
    if (!canViewDetails) return;
    const uniqueIds = ids.filter((id, index) => ids.indexOf(id) === index);
    if (uniqueIds.length === 0) return;
    setModalBatchIds(uniqueIds);
    setExpandedBatchId(uniqueIds[0]);
    setDetailTab("operator");
  };

  const toggleChecked = (batchId: string) => {
    setCheckedIds(prev => prev.includes(batchId) ? prev.filter(id => id !== batchId) : [...prev, batchId]);
  };


  const saveAccess = () => {
    if (!canViewDetails || !canEdit) return;
    setAccessSaved(true);
    window.setTimeout(() => setAccessSaved(false), 1600);
  };

  const handleCreateBatch = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canCreate) return;
    const name = draft.name.trim();
    if (!name) return;

    const now = new Date().toISOString();
    const id = nextBatchId(batches);
    const batch: IncomingBatch = {
      id,
      name,
      vendor: draft.vendor,
      destination: draft.destination,
      owner: draft.owner,
      totalItems: Math.max(1, Number(draft.totalItems) || 1),
      priority: draft.priority,
      status: "Active",
      eta: draft.eta,
      createdAt: now,
      updatedAt: now,
      notes: draft.notes.trim(),
      stages: buildIncomingStages(0, -1),
      exceptions: [],
      activity: [
        {
          id: `act-${Date.now()}`,
          person: draft.owner,
          action: "Created",
          detail: "Batch created",
          time: now,
        },
      ],
    };

    setBatches(prev => [batch, ...prev]);
    openBatchModal([id]);
    setDraft(emptyDraft);
    setCreateOpen(false);
  };

  const handleCompleteStage = (batchId: string) => {
    updateBatch(batchId, batch => {
      const now = new Date().toISOString();
      const activeIndex = batch.stages.findIndex(stage => stage.status === "active" || stage.status === "stuck");
      if (activeIndex < 0) return batch;

      const stages = batch.stages.map((stage, index) => {
        if (index === activeIndex) {
          return { ...stage, status: "completed" as const, completedBy: batch.owner, completedAt: now };
        }
        if (index === activeIndex + 1) {
          return { ...stage, status: "active" as const };
        }
        return stage;
      });
      const nextStage = stages[activeIndex + 1];
      const openExceptions = batch.exceptions.filter(item => item.status === "Open").length;
      const status: IncomingBatchStatus = nextStage ? (openExceptions ? "Exception" : "Active") : "Completed";

      return {
        ...batch,
        stages,
        owner: nextStage?.owner || batch.owner,
        status,
        updatedAt: now,
        activity: [
          {
            id: `act-${Date.now()}`,
            person: batch.owner,
            action: "Completed",
            detail: batch.stages[activeIndex].label,
            time: now,
          },
          ...batch.activity,
        ],
      };
    });
  };

  const handleFlagException = (batchId: string) => {
    updateBatch(batchId, batch => {
      const now = new Date().toISOString();
      const active = currentStage(batch);
      const exceptionTitle = `${active.label} needs review`;
      return {
        ...batch,
        status: "Exception",
        updatedAt: now,
        stages: batch.stages.map(stage => stage.id === active.id ? { ...stage, status: "stuck" } : stage),
        exceptions: [
          {
            id: `exc-${Date.now()}`,
            stageId: active.id,
            title: exceptionTitle,
            owner: batch.owner,
            createdAt: now,
            status: "Open",
          },
          ...batch.exceptions,
        ],
        activity: [
          {
            id: `act-${Date.now()}`,
            person: batch.owner,
            action: "Flagged",
            detail: exceptionTitle,
            time: now,
          },
          ...batch.activity,
        ],
      };
    });
  };

  const handleOwnerChange = (batchId: string, owner: string) => {
    updateBatch(batchId, batch => ({
      ...batch,
      owner,
      updatedAt: new Date().toISOString(),
    }));
  };

  const modals = (
    <>
      {canCreate && createOpen && (
        <CreateBatchModal
          draft={draft}
          onDraftChange={setDraft}
          onClose={() => setCreateOpen(false)}
          onSubmit={handleCreateBatch}
        />
      )}

      {canViewDetails && modalBatches.length > 0 && (
        <BatchSelectionModal
          canEdit={canEdit}
          allowedViews={allowedViews}
          batches={modalBatches}
          expandedBatchId={expandedBatchId || modalBatches[0].id}
          activeTab={detailTab}
          accessDropdownOpen={accessDropdownOpen}
          accessSelectedUsers={accessSelectedUsers}
          accessCanView={accessCanView}
          accessCanEdit={accessCanEdit}
          accessSaved={accessSaved}
          selectedAccessCount={selectedAccessCount}
          onAccessDropdownOpen={setAccessDropdownOpen}
          onAccessUsersChange={setAccessSelectedUsers}
          onAccessCanViewChange={setAccessCanView}
          onAccessCanEditChange={setAccessCanEdit}
          onSaveAccess={saveAccess}
          onExpandBatch={id => {
            setExpandedBatchId(id);
            setDetailTab("operator");
          }}
          onTabChange={setDetailTab}
          onClose={() => {
            setModalBatchIds([]);
            setExpandedBatchId(null);
          }}
          onCompleteStage={handleCompleteStage}
          onFlagException={handleFlagException}
          onOwnerChange={handleOwnerChange}
        />
      )}
    </>
  );

  const viewSwitch = (
    null
  );

  if (view === "health") {
    return (
      <>
        <IncomingBatchHealth
          batches={batches}
          onOpen={healthOpen}
          headerActions={<>
            {viewSwitch}
            <button type="button" disabled={!canCreate} onClick={() => canCreate && setCreateOpen(true)} className="tm-btn tm-cta">
              <Plus size={14} /> New Batch
            </button>
          </>}
        />
        {modals}
      </>
    );
  }

  return (
    <div className="space-y-5 select-none">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-dark-text">Incoming Batches</h2>
          <p className="mt-0.5 text-[11px] text-dark-text3">
            Track vendor batches from media receipt through final sync verification.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {viewSwitch}
          <button
            type="button"
            disabled={!canCreate}
            onClick={() => canCreate && setCreateOpen(true)}
            className="btn-primary inline-flex items-center gap-2 px-3 py-2 text-xs"
          >
            <Plus size={14} />
            New Batch
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: "Open batches", value: stats.total, helper: "Total batches tracked", color: "#a56dff" },
          { label: "In progress", value: stats.active, helper: "Moving through stages", color: "#4cf0d0" },
          { label: "Open exceptions", value: stats.exceptions, helper: "Need manager decision", color: "#ff4f7a" },
          { label: "Completed today", value: stats.completedToday, helper: "Finished batches", color: "#7ce38b" },
        ].map(card => (
          <div key={card.label} className="card relative overflow-hidden border-dark-border/80 bg-dark-bg2/50 p-4">
            <div className="absolute right-[-18px] top-[-18px] h-16 w-16 rounded-full opacity-20" style={{ backgroundColor: card.color }} />
            <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">{card.label}</div>
            <div className="mt-2 text-2xl font-black text-dark-text">{card.value}</div>
            <div className="mt-1 text-[10px] text-dark-text3">{card.helper}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[260px] flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Search batch, vendor, destination, owner..."
            className="input-field w-full border-dark-border bg-dark-bg2/60 py-2 pl-9 text-xs"
          />
          {search && (
            <button type="button" onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-dark-text3 hover:text-dark-text2">
              <X size={14} />
            </button>
          )}
        </div>
        <select value={ownerFilter} onChange={event => setOwnerFilter(event.target.value)} className="input-field h-9 min-w-[150px] text-xs">
          <option value="">All owners</option>
          {incomingEmployees.map(person => <option key={person.id} value={person.name}>{person.name}</option>)}
        </select>
        <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} className="input-field h-9 min-w-[150px] text-xs">
          <option value="">All statuses</option>
          {(["Active", "Stuck", "Exception", "Completed"] as IncomingBatchStatus[]).map(status => <option key={status} value={status}>{status}</option>)}
        </select>
        <select value={stageFilter} onChange={event => setStageFilter(event.target.value)} className="input-field h-9 min-w-[190px] text-xs">
          <option value="">All stages</option>
          {buildIncomingStages().map(stage => <option key={stage.id} value={stage.id}>{stage.label}</option>)}
        </select>
        <span className="ml-auto text-xs text-dark-text3">{filteredBatches.length} batch{filteredBatches.length === 1 ? "" : "es"} shown</span>
      </div>

      {checkedIds.length > 0 && (
        <div className="flex justify-end">
          <button type="button" disabled={!canViewDetails} onClick={() => openBatchModal(checkedIds)} className="rounded-lg bg-indigo-500 px-4 py-2 text-xs font-black text-white hover:bg-indigo-400">Open Selected</button>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-dark-border/80 bg-dark-bg2 shadow-sm">
        <div className="overflow-x-auto">
          <ColorableTable id="IncomingBatchTab-1"><table className="w-full min-w-[1120px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-dark-bg2">
              <tr className="border-b-2 border-dark-border text-[10px] font-semibold uppercase tracking-wide text-indigo-200">
                <th className="w-[64px] px-2 py-2.5">
                  <span className="inline-flex rounded-md border border-indigo-500/30 bg-indigo-500/20 px-3 py-1 text-[10px] font-black text-indigo-200 shadow-sm">EDIT</span>
                </th>
                {["Batch #", "Vendor", "Destination", "Owner", "Current Stage", "Progress", "Items", "ETA", "Status", "Priority"].map(header => (
                  <th key={header} className="px-2 py-2.5">
                    <span className="inline-flex rounded-md border border-indigo-500/30 bg-indigo-500/20 px-3 py-1 text-[10px] font-black text-indigo-200 shadow-sm">{header}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-dark-border/50 text-dark-text">
              {filteredBatches.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-14 text-center text-dark-text3">No incoming batches found.</td>
                </tr>
              ) : filteredBatches.map(batch => {
                const stage = currentStage(batch);
                const progress = progressFor(batch);
                const checked = checkedIds.includes(batch.id);
                return (
                  <tr
                    key={batch.id}
                    onClick={() => openBatchModal([batch.id])}
                    className="cursor-pointer transition-colors hover:bg-dark-bg3/50 h-10"
                  >
                    <td className="px-2 py-2" onClick={event => event.stopPropagation()}>
                      <button type="button" onClick={() => toggleChecked(batch.id)} className={`flex h-4 w-4 items-center justify-center rounded border shadow-inner ${checked ? "border-indigo-400 bg-indigo-500 text-white" : "border-slate-500 bg-dark-bg3 text-transparent hover:border-indigo-400"}`}>
                        <Check size={11} />
                      </button>
                    </td>
                    <td className="px-2 py-2">
                      <div className="font-black text-indigo-200">{batch.id}</div>
                      <div className="mt-0.5 max-w-[240px] truncate text-[11px] text-dark-text3">{batch.name}</div>
                    </td>
                    <td className="px-2 py-2 font-semibold text-dark-text2">{batch.vendor}</td>
                    <td className="px-2 py-2 font-semibold text-dark-text2">{batch.destination}</td>
                    <td className="px-2 py-2 font-semibold text-dark-text2">{batch.owner}</td>
                    <td className="px-2 py-2">
                      <div className="font-bold text-dark-text2">{stage.label}</div>
                      <div className="mt-0.5 text-[10px] text-dark-text3">Next action</div>
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-28 rounded-full bg-dark-bg3">
                          <div className="h-full rounded-full bg-[#4cf0d0]" style={{ width: `${progress.percent}%` }} />
                        </div>
                        <span className="text-[11px] font-black text-dark-text2">{progress.completed}/{progress.total}</span>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right font-black tabular-nums text-dark-text2">{batch.totalItems}</td>
                    <td className="px-2 py-2 font-semibold text-dark-text2">{formatDate(batch.eta)}</td>
                    <td className="px-2 py-2"><span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-black ${statusClass[batch.status]}`}>{batch.status}</span></td>
                    <td className="px-2 py-2"><span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-black ${priorityClass[batch.priority]}`}>{batch.priority}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table></ColorableTable>
        </div>
      </div>

      {modals}
    </div>
  );
}

function CreateBatchModal({
  draft,
  onDraftChange,
  onClose,
  onSubmit,
}: {
  draft: BatchDraft;
  onDraftChange: (draft: BatchDraft) => void;
  onClose: () => void;
  onSubmit: (event: React.FormEvent) => void;
}) {
  const update = (key: keyof BatchDraft, value: string) => onDraftChange({ ...draft, [key]: value });

  return (
    <>
      <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[99999] bg-slate-950/55 backdrop-blur-[1px]" aria-hidden="true" /></PageOverlay>
      <PageOverlay><div
        className="fixed inset-y-0 z-[100000] flex items-center justify-center p-4"
        style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}
      >
        <form onSubmit={onSubmit} className="w-full max-w-[520px] overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/50">
        <div className="flex items-start justify-between border-b border-dark-border px-5 py-4">
          <div>
            <h3 className="text-base font-black text-dark-text">New batch</h3>
            <p className="mt-1 text-[11px] text-dark-text3">Group of styles moving through listing together.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
            <X size={18} />
          </button>
        </div>

        <div className="grid gap-4 p-5">
          <Field label="Batch name">
            <input value={draft.name} onChange={event => update("name", event.target.value)} placeholder="e.g. New York - MNM Couture drop 13" className="input-field h-9 w-full text-xs" autoFocus />
          </Field>
          <Field label="Source / vendor">
            <select value={draft.vendor} onChange={event => update("vendor", event.target.value)} className="input-field h-9 w-full text-xs">
              {incomingVendors.map(vendor => <option key={vendor} value={vendor}>{vendor}</option>)}
            </select>
          </Field>
          <Field label="Destination">
            <select value={draft.destination} onChange={event => update("destination", event.target.value)} className="input-field h-9 w-full text-xs">
              {incomingDestinations.map(destination => <option key={destination} value={destination}>{destination}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Owner">
              <select value={draft.owner} onChange={event => update("owner", event.target.value)} className="input-field h-9 w-full text-xs">
                {incomingEmployees.map(person => <option key={person.id} value={person.name}>{person.name}</option>)}
              </select>
            </Field>
            <Field label="Total items">
              <input type="number" min={1} value={draft.totalItems} onChange={event => update("totalItems", event.target.value)} className="input-field h-9 w-full text-xs" />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Priority">
              <select value={draft.priority} onChange={event => update("priority", event.target.value as IncomingBatchPriority)} className="input-field h-9 w-full text-xs">
                {(["Low", "Medium", "High", "Urgent"] as IncomingBatchPriority[]).map(priority => <option key={priority} value={priority}>{priority}</option>)}
              </select>
            </Field>
            <Field label="ETA">
              <input type="date" value={draft.eta} onChange={event => update("eta", event.target.value)} className="input-field h-9 w-full text-xs" />
            </Field>
          </div>
          <Field label="Notes">
            <textarea value={draft.notes} onChange={event => update("notes", event.target.value)} placeholder="Optional handoff notes..." className="input-field min-h-[92px] w-full resize-y text-xs" />
          </Field>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-dark-border bg-dark-bg/40 px-5 py-4">
          <button type="button" onClick={onClose} className="btn-secondary px-4 py-2 text-xs">Cancel</button>
          <button type="submit" disabled={!draft.name.trim()} className="btn-primary px-4 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50">
            Create batch
          </button>
        </div>
        </form>
      </div></PageOverlay>
    </>
  );
}

function BatchSelectionModal({
  canEdit,
  allowedViews,
  batches,
  expandedBatchId,
  activeTab,
  accessDropdownOpen,
  accessSelectedUsers,
  accessCanView,
  accessCanEdit,
  accessSaved,
  selectedAccessCount,
  onAccessDropdownOpen,
  onAccessUsersChange,
  onAccessCanViewChange,
  onAccessCanEditChange,
  onSaveAccess,
  onExpandBatch,
  onTabChange,
  onClose,
  onCompleteStage,
  onFlagException,
  onOwnerChange,
}: {
  canEdit: boolean;
  allowedViews: readonly DetailTab[];
  batches: IncomingBatch[];
  expandedBatchId: string;
  activeTab: DetailTab | undefined;
  accessDropdownOpen: boolean;
  accessSelectedUsers: Record<string, boolean>;
  accessCanView: boolean;
  accessCanEdit: boolean;
  accessSaved: boolean;
  selectedAccessCount: number;
  onAccessDropdownOpen: (open: boolean) => void;
  onAccessUsersChange: (users: Record<string, boolean>) => void;
  onAccessCanViewChange: (value: boolean) => void;
  onAccessCanEditChange: (value: boolean) => void;
  onSaveAccess: () => void;
  onExpandBatch: (id: string) => void;
  onTabChange: (tab: DetailTab) => void;
  onClose: () => void;
  onCompleteStage: (batchId: string) => void;
  onFlagException: (batchId: string) => void;
  onOwnerChange: (batchId: string, owner: string) => void;
}) {
  return (
    <>
      <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[99999] bg-slate-950/55 backdrop-blur-[1px]" aria-hidden="true" /></PageOverlay>
      <PageOverlay><div
        className="fixed inset-y-0 z-[100000] flex items-center justify-center p-4"
        style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}
      >
        <div className="flex max-h-[calc(100vh-2rem)] w-full max-w-[1180px] flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/50 lg:-translate-x-10">
        <div className="flex flex-wrap items-center gap-2.5 border-b border-dark-border px-4 py-2">
          <div className="min-w-0">
            <h3 className="text-base font-black text-dark-text">Incoming batch review</h3>
            <p className="mt-0.5 text-[11px] text-dark-text3">{batches.length} batch{batches.length === 1 ? "" : "es"} selected. Click any row to expand details.</p>
          </div>
          {canEdit && <AccessControllerBar
            accessDropdownOpen={accessDropdownOpen}
            accessSelectedUsers={accessSelectedUsers}
            accessCanView={accessCanView}
            accessCanEdit={accessCanEdit}
            accessSaved={accessSaved}
            selectedAccessCount={selectedAccessCount}
            onAccessDropdownOpen={onAccessDropdownOpen}
            onAccessUsersChange={onAccessUsersChange}
            onAccessCanViewChange={onAccessCanViewChange}
            onAccessCanEditChange={onAccessCanEditChange}
            onSaveAccess={onSaveAccess}
          />}
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
            <X size={18} />
          </button>
        </div>

        <div className="border-b border-dark-border bg-dark-bg2 px-4 pt-1.5">
          <div className="flex gap-1">
            {([
              ["operator", "Operator"],
              ["manager", "Manager"],
              ["me", "Me"],
            ] as const).filter(([key]) => allowedViews.includes(key)).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => onTabChange(key)}
                className={`min-w-[100px] rounded-t-lg px-4 py-2 text-xs font-black transition-colors ${
                  activeTab === key
                    ? "border border-dark-border border-b-dark-bg bg-dark-bg text-pink-300"
                    : "text-dark-text3 hover:text-dark-text2"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-y-auto bg-dark-bg/70 p-3">
          {!activeTab && <p className="text-xs text-dark-text3">No batch detail tabs are available with your current access.</p>}
          {batches.length === 1 ? (() => {
            const batch = batches[0];
            const progress = progressFor(batch);
            const stage = currentStage(batch);
            return (
              <div className="space-y-3">
                <div className="rounded-xl border border-indigo-500/60 bg-dark-bg2 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-black text-indigo-200">{batch.id}</span>
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-black ${statusClass[batch.status]}`}>{batch.status}</span>
                      </div>
                      <div className="mt-0.5 text-[10px] font-semibold text-dark-text3">{batch.name}</div>
                    </div>
                    <div className="text-xs font-bold text-dark-text2">Owner: {batch.owner}</div>
                    <div className="text-xs">
                      <div className="font-bold text-dark-text2">{stage.label}</div>
                      <div className="text-[10px] text-dark-text3">Current stage</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-24 rounded-full bg-dark-bg3"><div className="h-full rounded-full bg-[#4cf0d0]" style={{ width: `${progress.percent}%` }} /></div>
                      <span className="text-xs font-black text-dark-text2">{progress.completed}/{progress.total}</span>
                    </div>
                  </div>
                </div>
                {activeTab === "operator" && (
                  <OperatorTab
                    canEdit={canEdit}
                    batch={batch}
                    stage={stage}
                    onCompleteStage={() => onCompleteStage(batch.id)}
                    onFlagException={() => onFlagException(batch.id)}
                    onOwnerChange={owner => onOwnerChange(batch.id, owner)}
                  />
                )}
                {activeTab === "manager" && <ManagerTab batch={batch} progress={progress} />}
                {activeTab === "me" && <MeTab batch={batch} />}
              </div>
            );
          })() : (
          <div className="space-y-3">
            {batches.map(batch => {
              const expanded = batch.id === expandedBatchId;
              const progress = progressFor(batch);
              const stage = currentStage(batch);
              return (
                <div key={batch.id} className={`overflow-hidden rounded-xl border bg-dark-bg2 ${expanded ? "border-indigo-500/60" : "border-dark-border"}`}>
                  <button type="button" onClick={() => onExpandBatch(batch.id)} className="grid w-full grid-cols-[1fr_140px_170px_130px_42px] items-center gap-3 px-4 py-3 text-left text-xs transition-colors hover:bg-dark-bg3/55">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-black text-indigo-200">{batch.id}</span>
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-black ${statusClass[batch.status]}`}>{batch.status}</span>
                      </div>
                      <div className="mt-1 truncate text-[11px] font-semibold text-dark-text3">{batch.name}</div>
                    </div>
                    <div className="font-bold text-dark-text2">{batch.owner}</div>
                    <div>
                      <div className="font-bold text-dark-text2">{stage.label}</div>
                      <div className="text-[10px] text-dark-text3">Current stage</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-20 rounded-full bg-dark-bg3"><div className="h-full rounded-full bg-[#4cf0d0]" style={{ width: `${progress.percent}%` }} /></div>
                      <span className="font-black text-dark-text2">{progress.completed}/{progress.total}</span>
                    </div>
                    <ChevronDown size={16} className={`justify-self-end text-dark-text3 transition-transform ${expanded ? "rotate-180" : ""}`} />
                  </button>

                  {expanded && (
                    <div className="border-t border-dark-border bg-dark-bg/35 p-5">
                      {activeTab === "operator" && (
                        <OperatorTab
                    canEdit={canEdit}
                          batch={batch}
                          stage={stage}
                          onCompleteStage={() => onCompleteStage(batch.id)}
                          onFlagException={() => onFlagException(batch.id)}
                          onOwnerChange={owner => onOwnerChange(batch.id, owner)}
                        />
                      )}
                      {activeTab === "manager" && <ManagerTab batch={batch} progress={progress} />}
                      {activeTab === "me" && <MeTab batch={batch} />}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          )}
        </div>

        <div className="flex justify-end border-t border-dark-border bg-dark-bg2 px-4 py-2.5">
          <button type="button" onClick={onClose} className="rounded-lg bg-pink-500 px-5 py-1.5 text-xs font-black text-white hover:bg-pink-400">Done</button>
        </div>
        </div>
      </div></PageOverlay>
    </>
  );
}

function AccessControllerBar({
  accessDropdownOpen,
  accessSelectedUsers,
  accessCanView,
  accessCanEdit,
  accessSaved,
  selectedAccessCount,
  onAccessDropdownOpen,
  onAccessUsersChange,
  onAccessCanViewChange,
  onAccessCanEditChange,
  onSaveAccess,
}: {
  accessDropdownOpen: boolean;
  accessSelectedUsers: Record<string, boolean>;
  accessCanView: boolean;
  accessCanEdit: boolean;
  accessSaved: boolean;
  selectedAccessCount: number;
  onAccessDropdownOpen: (open: boolean) => void;
  onAccessUsersChange: (users: Record<string, boolean>) => void;
  onAccessCanViewChange: (value: boolean) => void;
  onAccessCanEditChange: (value: boolean) => void;
  onSaveAccess: () => void;
}) {
  const selectedNames = incomingEmployees.filter(person => accessSelectedUsers[person.id]).map(person => person.name);

  return (
    <div className="ml-auto flex w-fit max-w-[620px] items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg px-1.5 py-1">
      <div className="flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-dark-text3">
        <UsersRound size={12} className="text-indigo-300" />
        <span>Overview Access</span>
      </div>
      <div className="relative w-[210px] shrink-0">
        <button type="button" onClick={() => onAccessDropdownOpen(!accessDropdownOpen)} className="input-field flex h-8 w-full items-center justify-between gap-1.5 px-2 text-left text-[10px]">
          <span className="truncate">{selectedNames.length === 0 ? "Select users" : selectedNames.length === 1 ? selectedNames[0] : `${selectedNames.length} users selected`}</span>
          <ChevronDown size={13} className={`shrink-0 text-dark-text3 transition-transform ${accessDropdownOpen ? "rotate-180" : ""}`} />
        </button>
        {accessDropdownOpen && (
          <div className="absolute left-0 top-full z-50 mt-1 w-80 rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/50">
            <div className="mb-1 flex items-center justify-between gap-2 border-b border-dark-border/70 pb-1.5 text-[10px]">
              <button type="button" onClick={() => onAccessUsersChange(Object.fromEntries(incomingEmployees.map(person => [person.id, true])))} className="font-bold text-indigo-300 hover:text-indigo-200">Select all</button>
              <button type="button" onClick={() => onAccessUsersChange({})} className="font-bold text-red-300 hover:text-red-200">Clear</button>
            </div>
            <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
              {incomingEmployees.map(person => {
                const checked = Boolean(accessSelectedUsers[person.id]);
                return (
                  <button key={person.id} type="button" onClick={() => onAccessUsersChange({ ...accessSelectedUsers, [person.id]: !checked })} className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors ${checked ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"}`}>
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border shadow-inner ${checked ? "border-indigo-300 bg-indigo-500 text-white" : "border-slate-400/80 bg-slate-700/70 text-transparent"}`}>
                      {checked && <Check size={11} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-bold">{person.name}</span>
                      <span className="block truncate text-[10px] text-dark-text3">{person.role}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <button type="button" disabled={selectedAccessCount === 0} onClick={() => onAccessCanViewChange(!accessCanView)} className={`flex h-8 w-8 items-center justify-center rounded-md border transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${accessCanView ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title="Overview view access"><Eye size={13} /></button>
      <button type="button" disabled={selectedAccessCount === 0} onClick={() => onAccessCanEditChange(!accessCanEdit)} className={`flex h-8 w-8 items-center justify-center rounded-md border transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${accessCanEdit ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title="Overview edit access"><Edit2 size={13} /></button>
      <button type="button" disabled={selectedAccessCount === 0} onClick={onSaveAccess} className="flex h-8 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 text-[10px] font-black text-indigo-200 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40">
        {accessSaved ? <Check size={12} className="text-emerald-300" /> : <Shield size={12} />}
        {accessSaved ? "Saved" : "Save"}
      </button>
    </div>
  );
}
function BatchDetailModal({
  batch,
  activeTab,
  onTabChange,
  onClose,
  onCompleteStage,
  onFlagException,
  onOwnerChange,
}: {
  batch: IncomingBatch;
  activeTab: DetailTab;
  onTabChange: (tab: DetailTab) => void;
  onClose: () => void;
  onCompleteStage: () => void;
  onFlagException: () => void;
  onOwnerChange: (owner: string) => void;
}) {
  const progress = progressFor(batch);
  const stage = currentStage(batch);

  return (
    <PageOverlay><div className="fixed inset-0 z-[100000] flex items-center justify-center p-4">
      <div className="flex max-h-[92vh] w-full max-w-[920px] flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/50">
        <div className="flex items-start justify-between border-b border-dark-border px-5 py-4">
          <div>
            <h3 className="text-base font-black text-dark-text">{batch.id}</h3>
            <p className="mt-1 text-[11px] text-dark-text3">{batch.vendor} - {batch.name} - {batch.destination}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
            <X size={18} />
          </button>
        </div>

        <div className="flex gap-1 border-b border-dark-border px-5 pt-3">
          {([
            ["operator", "Operator"],
            ["manager", "Manager"],
            ["me", "Me"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => onTabChange(key)}
              className={`rounded-t-lg px-4 py-2 text-xs font-bold transition-colors ${
                activeTab === key
                  ? "border border-dark-border border-b-dark-bg2 bg-dark-bg2 text-pink-300"
                  : "text-dark-text3 hover:text-dark-text2"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="overflow-y-auto p-5">
          {activeTab === "operator" && (
            <OperatorTab
              batch={batch}
              stage={stage}
              onCompleteStage={onCompleteStage}
              onFlagException={onFlagException}
              onOwnerChange={onOwnerChange}
            />
          )}
          {activeTab === "manager" && <ManagerTab batch={batch} progress={progress} />}
          {activeTab === "me" && <MeTab batch={batch} />}
        </div>

        <div className="flex justify-end border-t border-dark-border bg-dark-bg/40 px-5 py-4">
          <button type="button" onClick={onClose} className="btn-primary px-5 py-2 text-xs">Done</button>
        </div>
      </div>
    </div></PageOverlay>
  );
}

function OperatorTab({
  canEdit = true,
  batch,
  stage,
  onCompleteStage,
  onFlagException,
  onOwnerChange,
}: {
  canEdit?: boolean;
  batch: IncomingBatch;
  stage: IncomingBatchStage;
  onCompleteStage: () => void;
  onFlagException: () => void;
  onOwnerChange: (owner: string) => void;
}) {
  const isComplete = batch.status === "Completed";

  return (
    <div className="space-y-3">
      <StageProgress stages={batch.stages} />

      <div className="rounded-xl border border-dark-border bg-dark-bg3/45 p-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="text-sm font-black text-dark-text">{isComplete ? "Batch complete" : `Next: ${stage.label}`}</h4>
            <p className="mt-0.5 text-[10px] text-dark-text3">{isComplete ? "All stages have been completed." : stage.description}</p>
          </div>
          <span className="rounded-full bg-dark-bg2 px-2 py-1 text-[10px] font-bold text-dark-text3">
            Step {Math.min(batch.stages.findIndex(item => item.id === stage.id) + 1, batch.stages.length)} of {batch.stages.length}
          </span>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!canEdit || isComplete}
            onClick={() => canEdit && onCompleteStage()}
            className="inline-flex items-center gap-2 rounded-lg bg-[#4cf0d0] px-4 py-1.5 text-xs font-black text-slate-950 transition-colors hover:bg-[#65ffe0] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CheckCircle2 size={14} />
            Mark "{stage.label}" complete
          </button>
          <button
            type="button"
            disabled={!canEdit || isComplete}
            onClick={() => canEdit && onFlagException()}
            className="inline-flex items-center gap-2 rounded-lg border border-red-500/25 bg-red-500/10 px-4 py-1.5 text-xs font-bold text-red-300 hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <AlertTriangle size={14} />
            Flag exception instead
          </button>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[260px_1fr]">
        <div>
          <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-dark-text3">Currently assigned to</div>
          <select disabled={!canEdit} value={batch.owner} onChange={event => onOwnerChange(event.target.value)} className="input-field h-9 w-full text-xs">
            {incomingEmployees.map(person => <option key={person.id} value={person.name}>{person.name}</option>)}
          </select>
          <p className="mt-1 text-[10px] leading-snug text-dark-text3">Override the automatic handoff if this needs to go to someone else.</p>
        </div>
        <ActivityLog batch={batch} />
      </div>
    </div>
  );
}

function ManagerTab({ batch, progress }: { batch: IncomingBatch; progress: ReturnType<typeof progressFor> }) {
  const openExceptions = batch.exceptions.filter(item => item.status === "Open");
  const stuckStage = batch.stages.find(stage => stage.status === "stuck");

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <MetricCard label="Completed" value={`${progress.completed}/${progress.total}`} icon={<CheckCircle2 size={14} />} />
        <MetricCard label="Progress" value={`${progress.percent}%`} icon={<Clock3 size={14} />} />
        <MetricCard label="Exceptions" value={openExceptions.length} icon={<AlertTriangle size={14} />} tone={openExceptions.length ? "danger" : "normal"} />
        <MetricCard label="Next owner" value={batch.owner} icon={<UserRound size={14} />} />
      </div>

      <div className="rounded-xl border border-dark-border bg-dark-bg3/35 p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-black text-dark-text">Batch health</h4>
            <p className="mt-1 text-[11px] text-dark-text3">
              {stuckStage ? `Stuck at ${stuckStage.label}. Owner: ${batch.owner}.` : "No stuck stage in this batch right now."}
            </p>
          </div>
          <span className={`inline-flex rounded-full border px-2 py-1 text-[10px] font-bold ${statusClass[batch.status]}`}>{batch.status}</span>
        </div>
        <div className="h-2 rounded-full bg-dark-bg2">
          <div className="h-full rounded-full bg-gradient-to-r from-[#4cf0d0] to-[#ff4fa3]" style={{ width: `${progress.percent}%` }} />
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="card border-dark-border/80 bg-dark-bg2/40 p-0">
          <div className="border-b border-dark-border px-4 py-3 text-xs font-black text-dark-text">Stage review</div>
          <div className="divide-y divide-dark-border/60">
            {batch.stages.map((stage, index) => (
              <div key={stage.id} className="grid grid-cols-[28px_1fr_120px_120px] items-center gap-3 px-4 py-3 text-xs">
                <span className="font-black text-dark-text3">{index + 1}</span>
                <div>
                  <div className="font-bold text-dark-text2">{stage.label}</div>
                  <div className="mt-0.5 text-[10px] text-dark-text3">{stage.description}</div>
                </div>
                <span className="text-dark-text2">{stage.owner}</span>
                <StageBadge status={stage.status} />
              </div>
            ))}
          </div>
        </div>

        <div className="card border-dark-border/80 bg-dark-bg2/40 p-4">
          <div className="mb-3 text-xs font-black text-dark-text">Exceptions needing decision</div>
          {openExceptions.length === 0 ? (
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3 text-[11px] text-emerald-300">No open exceptions.</div>
          ) : (
            <div className="space-y-2">
              {openExceptions.map(exception => (
                <div key={exception.id} className="rounded-lg border border-red-500/25 bg-red-500/10 p-3">
                  <div className="text-xs font-bold text-red-200">{exception.title}</div>
                  <div className="mt-1 text-[10px] text-dark-text3">Owner: {exception.owner} - {formatDateTime(exception.createdAt)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MeTab({ batch }: { batch: IncomingBatch }) {
  const employeeRows = incomingEmployees.map(person => {
    const completed = batch.stages.filter(stage => stage.completedBy === person.name).length;
    const assigned = batch.stages.filter(stage => stage.owner === person.name).length;
    const percent = Math.round((completed / Math.max(1, assigned || batch.stages.length)) * 100);
    return { person, completed, assigned, percent };
  });

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
        <div className="card border-dark-border/80 bg-dark-bg2/40 p-0">
        <div className="border-b border-dark-border px-4 py-3 text-xs font-black text-dark-text">Employee stage work</div>
        <div className="divide-y divide-dark-border/60">
          {employeeRows.map(row => (
            <div key={row.person.id} className="grid grid-cols-[160px_1fr_100px] items-center gap-3 px-4 py-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: row.person.color }} />
                <div>
                  <div className="font-bold text-dark-text2">{row.person.name}</div>
                  <div className="text-[10px] text-dark-text3">{row.person.role}</div>
                </div>
              </div>
              <div className="h-1.5 rounded-full bg-dark-bg3">
                <div className="h-full rounded-full" style={{ width: `${Math.min(100, row.percent)}%`, backgroundColor: row.person.color }} />
              </div>
              <div className="text-right text-[11px] font-bold text-dark-text2">
                {row.completed} done
                <div className="text-[10px] font-medium text-dark-text3">{row.assigned} assigned</div>
              </div>
            </div>
          ))}
        </div>
      </div>

        <ActivityLog batch={batch} title="Contribution timeline" />
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3">{label}</div>
      {children}
    </label>
  );
}

function StageProgress({ stages }: { stages: IncomingBatchStage[] }) {
  return (
    <div className="px-2 py-1.5">
      <div className="grid" style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))` }}>
        {stages.map((stage, index) => {
          const active = stage.status === "active" || stage.status === "stuck";
          const completed = stage.status === "completed";
          const color = completed ? "#4cf0d0" : active ? "#ff4fa3" : "#2b2d3a";
          return (
            <div key={stage.id} className="relative flex flex-col items-center text-center">
              {index > 0 && (
                <div className="absolute left-[-50%] top-[9px] h-0.5 w-full" style={{ backgroundColor: completed || active ? "#4cf0d0" : "#2b2d3a" }} />
              )}
              <span className="relative z-10 h-4.5 w-4.5 rounded-full border border-dark-bg2" style={{ backgroundColor: color, width: 18, height: 18 }} />
              <div className={`mt-1 max-w-[130px] text-[10px] font-bold leading-tight ${active ? "text-dark-text" : "text-dark-text3"}`}>{stage.label}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StageBadge({ status }: { status: IncomingBatchStage["status"] }) {
  const classes = {
    completed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    active: "border-pink-500/35 bg-pink-500/10 text-pink-300",
    stuck: "border-red-500/35 bg-red-500/10 text-red-300",
    pending: "border-dark-border bg-dark-bg3 text-dark-text3",
  };
  return <span className={`inline-flex justify-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${classes[status]}`}>{status}</span>;
}

function MetricCard({ label, value, icon, tone = "normal" }: { label: string; value: React.ReactNode; icon: React.ReactNode; tone?: "normal" | "danger" }) {
  return (
    <div className={`rounded-xl border p-4 ${tone === "danger" ? "border-red-500/25 bg-red-500/10" : "border-dark-border bg-dark-bg3/35"}`}>
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-dark-text3">{icon}{label}</div>
      <div className="mt-2 text-lg font-black text-dark-text">{value}</div>
    </div>
  );
}

function ActivityLog({ batch, title = "Activity" }: { batch: IncomingBatch; title?: string }) {
  return (
    <div>
      <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-dark-text3">{title}</div>
      <div className="space-y-1.5">
        {batch.activity.length === 0 ? (
          <div className="rounded-lg border border-dark-border bg-dark-bg3/35 p-3 text-[11px] text-dark-text3">No activity yet.</div>
        ) : batch.activity.map(item => (
          <div key={item.id} className="flex items-start justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg3/35 px-3 py-2 text-[11px]">
            <div>
              <span className="font-black text-dark-text2">{item.person}</span>{" "}
              <span className="text-dark-text3">{item.action}</span>{" "}
              <span className="font-semibold text-dark-text2">{item.detail}</span>
            </div>
            <span className="shrink-0 text-[10px] text-dark-text3">{formatDateTime(item.time)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
