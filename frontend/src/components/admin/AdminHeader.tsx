import { PanelTitle } from "../products/PanelTitle";
import React from 'react';
import { Settings, LogOut } from 'lucide-react';

interface AdminHeaderProps {
  currentTime: string;
}

export const AdminHeader: React.FC<AdminHeaderProps> = ({ currentTime }) => {
  return (
    <div className="flex justify-between items-end mb-10 border-b border-dark-border pb-6 relative">
      <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 rounded-full blur-[100px] pointer-events-none"></div>
      
      <div>
        <div className="flex items-center gap-3 mb-2">
          <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
          <span className="text-dark-text2 font-mono text-xs uppercase tracking-widest">{currentTime} // SYSTEM ACTIVE</span>
        </div>
        <PanelTitle className="text-4xl font-black text-dark-text tracking-tighter uppercase">Product Intel</PanelTitle>
        <p className="text-dark-text3 mt-2 text-sm max-w-xl font-medium">Real-time SKU velocity, automated pricing intelligence, and inventory risk assessment.</p>
      </div>
      
      <div className="flex gap-3">
        <button type="button" className="p-3 text-dark-text2 hover:text-dark-text bg-dark-bg3 border border-dark-border rounded-lg hover:border-dark-border2 transition-all hover:bg-dark-border2 shadow-sm">
          <Settings size={18} />
        </button>
        <button type="button" className="px-4 py-2 text-red-400 hover:text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg hover:bg-red-500/20 transition-all font-bold text-sm flex items-center gap-2">
          <LogOut size={16} /> 
          <span>Disconnect</span>
        </button>
      </div>
    </div>
  );
};
