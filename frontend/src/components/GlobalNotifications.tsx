import React, { useEffect, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { X, CheckCircle2, AlertCircle, Info } from "lucide-react";

export type NotificationType = "success" | "error" | "info";

export interface NotificationPayload {
  id: string;
  title: string;
  message: string;
  type: NotificationType;
  duration?: number;
}

// Helper to trigger a notification from anywhere in the app
export function showNotification(title: string, message: string, type: NotificationType = "info", duration = 10000) {
  const event = new CustomEvent<NotificationPayload>("tdo:notification", {
    detail: { id: Math.random().toString(36).substring(2, 9), title, message, type, duration },
  });
  window.dispatchEvent(event);
}

export default function GlobalNotifications() {
  const [notifications, setNotifications] = useState<NotificationPayload[]>([]);

  useEffect(() => {
    const handleNotification = (event: Event) => {
      const customEvent = event as CustomEvent<NotificationPayload>;
      const payload = customEvent.detail;
      
      setNotifications((current) => [...current, payload]);

      if (payload.duration !== 0) {
        setTimeout(() => {
          removeNotification(payload.id);
        }, payload.duration || 10000);
      }
    };

    window.addEventListener("tdo:notification", handleNotification);
    return () => window.removeEventListener("tdo:notification", handleNotification);
  }, []);

  const removeNotification = useCallback((id: string) => {
    setNotifications((current) => current.filter((n) => n.id !== id));
  }, []);

  if (notifications.length === 0) return null;

  return createPortal(
    <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-3 w-full max-w-sm pointer-events-none">
      {notifications.map((notif) => {
        const isSuccess = notif.type === "success";
        const isError = notif.type === "error";
        
        return (
          <div
            key={notif.id}
            className={`pointer-events-auto w-full bg-white dark:bg-dark-bg2 rounded-xl shadow-xl border overflow-hidden transition-all transform duration-300 ease-out animate-in slide-in-from-right-8 fade-in flex items-start p-4 gap-3 ${
              isSuccess ? "border-emerald-200 dark:border-emerald-900/60" :
              isError ? "border-rose-200 dark:border-rose-900/60" :
              "border-slate-200 dark:border-dark-border"
            }`}
          >
            <div className={`mt-0.5 shrink-0 ${
              isSuccess ? "text-emerald-500" :
              isError ? "text-rose-500" :
              "text-indigo-500"
            }`}>
              {isSuccess && <CheckCircle2 className="w-5 h-5" />}
              {isError && <AlertCircle className="w-5 h-5" />}
              {!isSuccess && !isError && <Info className="w-5 h-5" />}
            </div>
            
            <div className="flex-1 min-w-0">
              <h4 className={`text-sm font-bold truncate ${
                isSuccess ? "text-emerald-900 dark:text-emerald-100" :
                isError ? "text-rose-900 dark:text-rose-100" :
                "text-slate-900 dark:text-white"
              }`}>
                {notif.title}
              </h4>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 line-clamp-3">
                {notif.message}
              </p>
            </div>
            
            <button
              onClick={() => removeNotification(notif.id)}
              className="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-dark-bg3 dark:hover:text-slate-200 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>,
    document.body
  );
}
