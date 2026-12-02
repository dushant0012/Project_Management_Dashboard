import React, { useState, useRef, useEffect } from "react";
import type { DepartmentOut, AdminUserOut } from "../../types/workOrders";
import { ChevronDown, Building2, ChevronRight, Check, Users } from "lucide-react";

interface Props {
  departments: DepartmentOut[];
  users: AdminUserOut[];
  value: string; // selected user id as string, or "" for all
  onChange: (val: string) => void;
  className?: string;
}

export default function DepartmentGroupedDropdown({ departments, users, value, onChange, className }: Props) {
  const [open, setOpen] = useState(false);
  const [expandedDepts, setExpandedDepts] = useState<Set<number>>(new Set());
  const ref = useRef<HTMLDivElement>(null);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const toggleDept = (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedDepts(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const selectedUser = users.find(u => u.id.toString() === value);
  const label = selectedUser ? selectedUser.username : "All Departments";

  // Group users by dept
  const deptGroups = departments.map(dept => ({
    dept,
    members: users.filter(u => u.department_id === dept.id && u.is_active),
  })).filter(g => g.members.length > 0);

  // Expand selected user's department by default
  useEffect(() => {
    if (selectedUser?.department_id) {
      setExpandedDepts(new Set([selectedUser.department_id]));
    }
  }, [selectedUser]);

  return (
    <div ref={ref} className={`relative ${className || ""}`}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between gap-1.5 bg-dark-bg3 border border-dark-border rounded-lg px-3 py-1.5 text-xs text-dark-text hover:border-indigo-500/40 transition-colors"
      >
        <div className="flex items-center gap-1.5 truncate">
          <Users size={12} className="text-dark-text3 shrink-0" />
          <span className={`truncate ${!selectedUser ? "text-dark-text3" : ""}`}>{label}</span>
        </div>
        <ChevronDown size={12} className={`text-dark-text3 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute top-full mt-1 left-0 w-64 bg-dark-bg2 border border-dark-border rounded-xl shadow-2xl z-50 max-h-80 overflow-y-auto py-1">
          {/* All */}
          <button
            onClick={() => { onChange(""); setOpen(false); }}
            className={`w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-dark-bg3 transition-colors ${!value ? "text-indigo-400" : "text-dark-text"}`}
          >
            <Users size={12} className="shrink-0" />
            <span className="flex-1 text-left font-medium">All Departments</span>
            {!value && <Check size={11} className="text-indigo-400" />}
          </button>

          {/* Department groups */}
          {deptGroups.map(({ dept, members }) => {
            const isExpanded = expandedDepts.has(dept.id);
            const hasSel = members.some(u => u.id.toString() === value);
            return (
              <div key={dept.id}>
                <button
                  onClick={e => toggleDept(dept.id, e)}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-dark-bg3 transition-colors"
                >
                  {isExpanded
                    ? <ChevronDown size={11} className="text-indigo-400 shrink-0" />
                    : <ChevronRight size={11} className="text-indigo-400 shrink-0" />
                  }
                  <Building2 size={11} className="text-indigo-400 shrink-0" />
                  <span className={`flex-1 text-left font-semibold ${hasSel ? "text-indigo-300" : "text-dark-text2"}`}>
                    {dept.name}
                  </span>
                  <span className="text-[9px] text-dark-text3 bg-dark-bg3 px-1.5 py-0.5 rounded">{members.length}</span>
                </button>

                {isExpanded && members.map(user => {
                  const isSelected = user.id.toString() === value;
                  return (
                    <button
                      key={user.id}
                      onClick={() => { onChange(user.id.toString()); setOpen(false); }}
                      className={`w-full flex items-center gap-2 pl-8 pr-3 py-1.5 text-xs hover:bg-dark-bg3 transition-colors ${isSelected ? "text-indigo-400 bg-indigo-500/5" : "text-dark-text"}`}
                    >
                      <div className="w-4 h-4 rounded-full bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-[8px] font-bold shrink-0">
                        {user.username.charAt(0).toUpperCase()}
                      </div>
                      <span className="flex-1 text-left truncate">{user.username}</span>
                      {isSelected && <Check size={10} className="text-indigo-400 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
