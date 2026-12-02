import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import type { BlogTopicItem } from "../../types";
import type { AdminUserOut, DepartmentOut } from "../../types/workOrders";
import { Building2, Check, ChevronDown, ChevronRight, ClipboardList, FileText, Search, UserCheck, X } from "lucide-react";

interface Props {
  topic?: BlogTopicItem | null;
  topics?: BlogTopicItem[];
  onClose: () => void;
  onSuccess?: () => void;
}

const getAvatarColor = (name: string) => {
  const colors = [
    "bg-red-500/20 text-red-400",
    "bg-orange-500/20 text-orange-400",
    "bg-amber-500/20 text-amber-400",
    "bg-green-500/20 text-green-400",
    "bg-teal-500/20 text-teal-400",
    "bg-cyan-500/20 text-cyan-400",
    "bg-blue-500/20 text-blue-400",
    "bg-indigo-500/20 text-indigo-400",
    "bg-violet-500/20 text-violet-400",
    "bg-pink-500/20 text-pink-400",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return colors[Math.abs(hash) % colors.length];
};

function descriptionForTopic(topic: BlogTopicItem | null | undefined) {
  return topic
    ? [
        `Blog topic: ${topic.title}`,
        `Category: ${topic.category || "N/A"}`,
        `Trending keyword: ${topic.trending_keyword || "N/A"}`,
        "",
        topic.reason || "",
      ].join("\n")
    : "";
}

export default function BlogTopicWorkOrderModal({ topic, topics = [], onClose, onSuccess }: Props) {
  const availableTopics = topics.length > 0 ? topics : (topic ? [topic] : []);
  const [selectedTopicIndex, setSelectedTopicIndex] = useState(0);
  const selectedTopic = availableTopics[selectedTopicIndex] || topic || null;

  const [departments, setDepartments] = useState<DepartmentOut[]>([]);
  const [allUsers, setAllUsers] = useState<AdminUserOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  const [selectedUser, setSelectedUser] = useState<AdminUserOut | null>(null);
  const [title, setTitle] = useState(selectedTopic?.title ? `Blog Task: ${selectedTopic.title}` : "Blog Topic Task");
  const [customDesc, setCustomDesc] = useState(descriptionForTopic(selectedTopic));
  const [priority, setPriority] = useState("medium");
  const [search, setSearch] = useState("");
  const [expandedDepts, setExpandedDepts] = useState<Set<number>>(new Set());
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    requestAnimationFrame(() => setIsOpen(true));
  }, []);

  useEffect(() => {
    setTitle(selectedTopic?.title ? `Blog Task: ${selectedTopic.title}` : "Blog Topic Task");
    setCustomDesc(descriptionForTopic(selectedTopic));
  }, [selectedTopicIndex]);

  const handleClose = () => {
    setIsOpen(false);
    setTimeout(onClose, 250);
  };

  useEffect(() => {
    Promise.all([
      api.admin.departments.list(),
      api.admin.users.list(),
    ]).then(([depts, users]) => {
      setDepartments(depts);
      setAllUsers(users.filter(u => u.is_active && u.department_id));
      setExpandedDepts(new Set(depts.map(d => d.id)));
    }).catch(e => setError(e.message || "Failed to load users")).finally(() => setLoading(false));
  }, []);

  const filteredDepts = departments.map(dept => {
    const members = allUsers.filter(u =>
      u.department_id === dept.id &&
      (search === "" || u.username.toLowerCase().includes(search.toLowerCase()))
    );
    return { dept, members };
  }).filter(({ members }) => members.length > 0 || search === "");

  const toggleDept = (id: number) => {
    setExpandedDepts(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (!selectedUser) { setError("Please select an assignee."); return; }
    if (!title.trim()) { setError("Please enter a task title."); return; }
    setSubmitting(true);
    setError("");
    try {
      const defaultDeadline = new Date();
      defaultDeadline.setHours(defaultDeadline.getHours() + 24);

      await api.workOrders.create({
        title: title.trim(),
        description: customDesc.trim() || undefined,
        assignees: [selectedUser.id],
        priority,
        deadline: defaultDeadline.toISOString(),
        imported_from: selectedTopic?.title ? `Blog Topic: ${selectedTopic.title}` : "Blog Topic Ideas",
      });
      setSuccess(true);
      setTimeout(() => { onSuccess?.(); handleClose(); }, 1200);
    } catch (e: any) {
      setError(e.message || "Failed to create work order");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div
        className={`fixed inset-0 bg-black/60 z-[60] transition-opacity duration-250 ${isOpen ? "opacity-100" : "opacity-0"}`}
        onClick={handleClose}
      />

      <div className={`fixed inset-0 z-[70] flex items-center justify-center p-4 transition-all duration-250 ${isOpen ? "opacity-100 scale-100" : "opacity-0 scale-95"}`}>
        <div className="bg-dark-bg2 border border-dark-border rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[90vh]" onClick={e => e.stopPropagation()}>
          <div className="p-5 border-b border-dark-border shrink-0">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/15 flex items-center justify-center">
                  <ClipboardList size={15} className="text-emerald-400" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold">Assign Work Order</h3>
                  <p className="text-[10px] text-dark-text3 mt-0.5">From blog topic ideas</p>
                </div>
              </div>
              <button onClick={handleClose} className="text-dark-text3 hover:text-dark-text transition-colors p-1">
                <X size={16} />
              </button>
            </div>

            {selectedTopic && (
              <div className="mt-3 bg-dark-bg3 border border-dark-border rounded-lg p-3 flex items-start gap-3">
                <div className="w-10 h-10 rounded-lg bg-violet-500/15 border border-violet-500/20 flex items-center justify-center shrink-0">
                  <FileText size={15} className="text-violet-300" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-bold text-dark-text line-clamp-2">{selectedTopic.title}</div>
                  <div className="flex flex-wrap gap-1 mt-2">
                    {selectedTopic.category && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/20">
                        {selectedTopic.category}
                      </span>
                    )}
                    {selectedTopic.trending_keyword && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/20">
                        {selectedTopic.trending_keyword}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {availableTopics.length > 1 && (
              <div>
                <label className="text-[11px] text-dark-text3 font-semibold uppercase tracking-wider block mb-1.5">
                  Select Blog Topic
                </label>
                <div className="grid grid-cols-1 gap-1.5 max-h-40 overflow-y-auto pr-1">
                  {availableTopics.map((item, idx) => (
                    <button
                      key={item.id ?? `${item.title}-${idx}`}
                      type="button"
                      onClick={() => setSelectedTopicIndex(idx)}
                      className={`text-left rounded-lg border px-3 py-2 transition-colors ${
                        selectedTopicIndex === idx
                          ? "bg-violet-500/15 border-violet-500/40"
                          : "bg-dark-bg3/40 border-dark-border hover:border-violet-500/30"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <span className="text-[10px] font-bold text-dark-text3 shrink-0">#{idx + 1}</span>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-dark-text truncate">{item.title}</div>
                          <div className="text-[10px] text-dark-text3 truncate mt-0.5">
                            {item.category || "Topic"}{item.trending_keyword ? ` · ${item.trending_keyword}` : ""}
                          </div>
                        </div>
                        {selectedTopicIndex === idx && <Check size={13} className="text-violet-300 shrink-0 mt-0.5" />}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="text-[11px] text-dark-text3 font-semibold uppercase tracking-wider block mb-1.5">
                Task Title
              </label>
              <input
                type="text"
                value={title}
                onChange={e => setTitle(e.target.value)}
                className="input-field w-full text-sm"
                placeholder="Task title..."
              />
            </div>

            <div>
              <label className="text-[11px] text-dark-text3 font-semibold uppercase tracking-wider block mb-1.5">
                Task Description
              </label>
              <textarea
                value={customDesc}
                onChange={e => setCustomDesc(e.target.value)}
                placeholder="What needs to be done for this blog topic?"
                className="input-field w-full h-24 text-xs resize-none"
              />
            </div>

            <div>
              <label className="text-[11px] text-dark-text3 font-semibold uppercase tracking-wider block mb-1.5">
                Priority
              </label>
              <div className="flex gap-2">
                {["low", "medium", "high", "urgent"].map(p => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPriority(p)}
                    className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold uppercase border transition-all ${
                      priority === p
                        ? p === "low" ? "bg-gray-500/20 text-gray-300 border-gray-500/40"
                          : p === "medium" ? "bg-blue-500/20 text-blue-300 border-blue-500/40"
                          : p === "high" ? "bg-orange-500/20 text-orange-300 border-orange-500/40"
                          : "bg-red-500/20 text-red-300 border-red-500/40"
                        : "bg-dark-bg3 text-dark-text3 border-dark-border hover:text-dark-text"
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-[11px] text-dark-text3 font-semibold uppercase tracking-wider block mb-2">
                Assign To
              </label>
              <div className="relative mb-3">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  type="text"
                  placeholder="Search people..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="input-field w-full pl-8 py-1.5 text-xs"
                />
              </div>

              {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Blog Topic Work Order" kind="list" avatar rows={4} />}>{loading ? null : (
                <div className="space-y-1 max-h-52 overflow-y-auto pr-1">
                  {filteredDepts.map(({ dept, members }) => (
                    <div key={dept.id}>
                      <button
                        type="button"
                        onClick={() => toggleDept(dept.id)}
                        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-dark-bg3 transition-colors"
                      >
                        <Building2 size={12} className="text-indigo-400 shrink-0" />
                        <span className="text-[11px] font-semibold text-indigo-300 flex-1 text-left">{dept.name}</span>
                        <span className="text-[9px] text-dark-text3 bg-dark-bg3 px-1.5 py-0.5 rounded">{members.length}</span>
                        {expandedDepts.has(dept.id) ? <ChevronDown size={11} className="text-dark-text3" /> : <ChevronRight size={11} className="text-dark-text3" />}
                      </button>

                      {expandedDepts.has(dept.id) && (
                        <div className="ml-4 space-y-0.5 mt-0.5">
                          {members.map(user => {
                            const isSelected = selectedUser?.id === user.id;
                            return (
                              <button
                                key={user.id}
                                type="button"
                                onClick={() => setSelectedUser(isSelected ? null : user)}
                                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-all text-left ${
                                  isSelected ? "bg-indigo-500/15 border border-indigo-500/30" : "hover:bg-dark-bg3 border border-transparent"
                                }`}
                              >
                                <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${getAvatarColor(user.username)}`}>
                                  {user.username.charAt(0).toUpperCase()}
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="text-xs font-medium text-dark-text truncate">{user.username}</div>
                                  <div className="text-[10px] text-dark-text3 truncate">{user.department_name || "No department"}</div>
                                </div>
                                {isSelected && <Check size={13} className="text-indigo-400 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}

                  {filteredDepts.length === 0 && (
                    <div className="text-center py-6 text-xs text-dark-text3">No users found</div>
                  )}
                </div>
              )}</PageLoadingBoundary>}
            </div>

            {error && <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 text-xs text-red-400">{error}</div>}
            {success && (
              <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-lg p-3 text-xs text-emerald-400 flex items-center gap-2">
                <Check size={14} /> Work order created and assigned!
              </div>
            )}
          </div>

          <div className="p-5 border-t border-dark-border shrink-0 flex gap-2">
            <button onClick={handleClose} className="btn-secondary flex-1">Cancel</button>
            <button
              onClick={handleSubmit}
              disabled={!selectedUser || submitting || success || !title.trim()}
              className="btn-primary flex-1"
             aria-busy={submitting}>
              {submitting
                ? <><Check size={13} /> Creating...</>
                : success
                ? <><Check size={13} /> Created!</>
                : <><UserCheck size={13} /> Assign Work Order</>
              }
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
