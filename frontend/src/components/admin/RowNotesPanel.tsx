import React, { useState } from 'react';
import { User, Headphones } from 'lucide-react';
import type { ProductData } from '../../data/mockProducts';

interface RowNotesPanelProps {
  row: ProductData;
}

export const RowNotesPanel: React.FC<RowNotesPanelProps> = ({ row }) => {
  const [managerNotes, setManagerNotes] = useState(row.managerNotes || '');
  const [agentNotes, setAgentNotes] = useState(row.agentNotes || '');

  const handleManagerChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setManagerNotes(val);
    row.managerNotes = val; // Mutate for simple persistence across expand/collapse
  };

  const handleAgentChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setAgentNotes(val);
    row.agentNotes = val; // Mutate for simple persistence across expand/collapse
  };

  return (
    <div className="border-t border-dark-border bg-dark-bg2/40 px-3 py-3">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Manager Notes */}
        <div>
          <div className="flex items-center gap-1.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-300">
            <User size={11} /> Manager Notes
          </div>
          <textarea
            value={managerNotes}
            onChange={handleManagerChange}
            placeholder="Add manager notes here..."
            className="w-full h-24 rounded-md border border-dark-border bg-dark-bg/60 p-2 text-[11px] text-dark-text2 focus:border-indigo-500/50 focus:outline-none focus:ring-1 focus:ring-indigo-500/50 resize-none transition-colors"
          />
        </div>

        {/* Agent Notes */}
        <div>
          <div className="flex items-center gap-1.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
            <Headphones size={11} /> Agent Notes
          </div>
          <textarea
            value={agentNotes}
            onChange={handleAgentChange}
            placeholder="Add agent notes here..."
            className="w-full h-24 rounded-md border border-dark-border bg-dark-bg/60 p-2 text-[11px] text-dark-text2 focus:border-emerald-500/50 focus:outline-none focus:ring-1 focus:ring-emerald-500/50 resize-none transition-colors"
          />
        </div>
      </div>
    </div>
  );
};
