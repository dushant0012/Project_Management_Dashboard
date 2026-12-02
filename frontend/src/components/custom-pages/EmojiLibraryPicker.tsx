import React, { Suspense, useEffect, useState } from "react";

const EmojiPicker = React.lazy(() => import("emoji-picker-react"));

interface EmojiLibraryPickerProps {
  onSelect: (emoji: string) => void;
  height?: number;
  width?: number | string;
  showTopQuickEmojis?: boolean;
}

export function EmojiLibraryPicker({ onSelect, height = 340, width = "100%", showTopQuickEmojis = true }: EmojiLibraryPickerProps) {
  const [theme, setTheme] = useState<"light" | "dark">(() => document.documentElement.classList.contains("dark") ? "dark" : "light");
  useEffect(() => {
    const root = document.documentElement;
    const syncTheme = () => setTheme(root.classList.contains("dark") ? "dark" : "light");
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  const compactStyle = {
    "--epr-header-padding": "7px",
    "--epr-search-input-height": "34px",
    "--epr-search-input-border-radius": "8px",
    "--epr-category-navigation-button-size": "30px",
    "--epr-category-label-height": "26px",
    "--epr-category-label-padding": "0 9px",
    "--epr-category-padding": "2px 7px",
    "--epr-emoji-size": "23px",
    "--epr-emoji-padding": "3px",
    "--epr-emoji-fullsize": "29px",
    "--epr-picker-border-radius": "10px",
  } as React.CSSProperties;

  return (
    <div className="flex flex-col">
      {showTopQuickEmojis && (
        <div className="mb-2 flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-dark-border dark:bg-dark-bg">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-dark-text3">Top emojis:</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelect("✅")}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/25 active:scale-95 dark:text-emerald-300"
              title="Green Tick (Done / Verified)"
            >
              <span className="text-xs leading-none">✅</span>
              <span className="text-[10px] font-bold">Tick</span>
            </button>
            <button
              type="button"
              onClick={() => onSelect("❌")}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-rose-500/30 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-500/25 active:scale-95 dark:text-rose-300"
              title="Red Cross (Not Done / Rejected)"
            >
              <span className="text-xs leading-none">❌</span>
              <span className="text-[10px] font-bold">Cross</span>
            </button>
          </div>
        </div>
      )}
      <Suspense fallback={<div className="grid place-items-center text-[10px] text-dark-text3" style={{ height }}>Loading emoji library…</div>}>
        <EmojiPicker
          height={height}
          width={width}
          style={compactStyle}
          lazyLoadEmojis
          theme={theme}
          emojiStyle="native"
          skinTonesDisabled
          autoFocusSearch={false}
          searchPlaceHolder="Search emojis"
          previewConfig={{ showPreview: false }}
          onEmojiClick={emoji => onSelect(emoji.emoji)}
        />
      </Suspense>
    </div>
  );
}
