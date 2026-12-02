import { api } from "../lib/api";
import type { BlogTopicItem } from "../types";

export const BLOG_TOPIC_CATEGORY_COLORS: Record<string, { bg: string; text: string; border: string }> = {
  prom:            { bg: "bg-pink-500/10",    text: "text-pink-400",    border: "border-pink-500/20" },
  evening:         { bg: "bg-violet-500/10",  text: "text-violet-400",  border: "border-violet-500/20" },
  bridal:          { bg: "bg-rose-500/10",    text: "text-rose-400",    border: "border-rose-500/20" },
  "wedding-guest": { bg: "bg-amber-500/10",   text: "text-amber-400",   border: "border-amber-500/20" },
  formal:          { bg: "bg-indigo-500/10",  text: "text-indigo-400",  border: "border-indigo-500/20" },
  celebrity:       { bg: "bg-emerald-500/10", text: "text-emerald-400", border: "border-emerald-500/20" },
};

interface Props {
  topics: BlogTopicItem[];
  onTopicsChange?: (topics: BlogTopicItem[]) => void;
  onTopicRejected?: (remainingTopics: BlogTopicItem[]) => Promise<void> | void;
  showActions?: boolean;
}

export default function BlogTopicCards({ topics, onTopicsChange, onTopicRejected, showActions = true }: Props) {
  async function setTopicStatus(id: number, status: string) {
    if (!id || !onTopicsChange) return;
    const previous = topics;
    const current = topics.find(t => t.id === id);
    const isNewReject = status === "rejected" && current?.status !== "rejected";
    const next = isNewReject
      ? topics.filter((t) => t.id !== id)
      : topics.map((t) => (t.id === id ? { ...t, status } : t));
    onTopicsChange(next);
    try {
      await api.updateBlogTopicStatus(id, status);
      if (isNewReject) await onTopicRejected?.(next);
    } catch {
      onTopicsChange(previous);
    }
  }

  return (
    <div className="flex flex-col gap-2.5 mt-3">
      {topics.map((t, i) => {
        const cat = BLOG_TOPIC_CATEGORY_COLORS[t.category] || {
          bg: "bg-dark-bg3",
          text: "text-dark-text3",
          border: "border-dark-border",
        };
        const isAccepted = t.status === "accepted";
        const isRejected = t.status === "rejected";
        const isWritten = t.status === "written";

        return (
          <div
            key={t.id ?? `${t.title}-${i}`}
            className={`relative p-3 rounded-xl border transition-all ${
              isWritten ? "bg-emerald-500/5 border-emerald-500/30 opacity-80" :
              isAccepted ? "bg-violet-500/5 border-violet-500/30" :
              isRejected ? "bg-dark-bg3/20 border-dark-border/40 opacity-50" :
              "bg-dark-bg3/30 border-dark-border/40 hover:border-violet-500/30"
            }`}
          >
            <div className="flex items-start gap-2 mb-2">
              <span className="text-[9px] font-bold text-dark-text3 mt-0.5 shrink-0">#{i + 1}</span>
              <h4 className="text-[12.5px] font-semibold text-dark-text leading-snug flex-1">
                {t.title}
              </h4>
            </div>

            <p className="text-[10.5px] text-dark-text2 leading-relaxed mb-2.5 line-clamp-3">
              {t.reason}
            </p>

            <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
              {t.category && (
                <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded ${cat.bg} ${cat.text} ${cat.border} border capitalize`}>
                  {t.category}
                </span>
              )}
              {t.trending_keyword && (
                <span className="text-[9px] bg-amber-500/10 text-amber-300 border border-amber-500/20 px-1.5 py-0.5 rounded">
                  {t.trending_keyword}
                </span>
              )}
            </div>

            {showActions && t.id && onTopicsChange && (
              <div className="flex items-center gap-1.5 pt-2 border-t border-dark-border/30">
                {isWritten ? (
                  <span className="text-[9px] font-bold text-emerald-400">Written</span>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setTopicStatus(t.id!, isAccepted ? "pending" : "accepted")}
                      className={`text-[9.5px] px-2 py-0.5 rounded font-semibold transition-colors ${
                        isAccepted ? "bg-violet-500/30 text-violet-300" : "bg-dark-bg3 text-dark-text3 hover:bg-violet-500/15 hover:text-violet-400"
                      }`}
                    >
                      {isAccepted ? "Accepted" : "Accept"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setTopicStatus(t.id!, "written")}
                      className="text-[9.5px] px-2 py-0.5 rounded font-semibold bg-dark-bg3 text-dark-text3 hover:bg-emerald-500/15 hover:text-emerald-400 transition-colors"
                    >
                      Mark written
                    </button>
                    <button
                      type="button"
                      onClick={() => setTopicStatus(t.id!, isRejected ? "pending" : "rejected")}
                      className={`text-[9.5px] px-2 py-0.5 rounded font-semibold transition-colors ml-auto ${
                        isRejected ? "bg-red-500/20 text-red-400" : "text-dark-text3 hover:text-red-400"
                      }`}
                    >
                      {isRejected ? "Restore" : "Reject"}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
