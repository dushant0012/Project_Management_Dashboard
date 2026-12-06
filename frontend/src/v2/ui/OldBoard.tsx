/**
 * The one board look used everywhere a page offers Sheet and Board:
 * the Tasks board (coloured column label, count, plain cards), shared so
 * dashboards, subtasks, rules, audits and skills all look the same.
 */
import { useState, type ReactNode } from "react";
import { GroupLabel } from "../../components/task_management/ui";
import "../../components/task_management/template.css";

export type OldBoardColumn<T> = { key: string; label: string; color: string; items: T[] };

/** Board colours, same as the Tasks board. */
export const BOARD_COLOR = { red: "#e2445c", amber: "#fdab3d", green: "#00c875", blue: "#579bfc", purple: "#a25ddc", grey: "#c4c4c4" } as const;

/** Picks a board colour from a Tailwind tone class (bg-red-100 text-red-700 → red). */
export function colorFromTone(tone: string): string {
  if (/red|rose/.test(tone)) return BOARD_COLOR.red;
  if (/amber|orange|yellow/.test(tone)) return BOARD_COLOR.amber;
  if (/emerald|green|teal/.test(tone)) return BOARD_COLOR.green;
  if (/blue|sky|cyan/.test(tone)) return BOARD_COLOR.blue;
  if (/indigo|violet|purple/.test(tone)) return BOARD_COLOR.purple;
  return BOARD_COLOR.grey;
}

export function OldBoard<T>({ columns, keyOf, card, onOpen, activeKey, empty = "Nothing here", onDropCard, tall = false }: {
  columns: OldBoardColumn<T>[];
  keyOf: (item: T) => string;
  card: (item: T) => ReactNode;
  onOpen?: (item: T) => void;
  activeKey?: string | null;
  empty?: ReactNode;
  /** Drag a card to another column (e.g. change its status). */
  onDropCard?: (columnKey: string, itemKey: string) => void;
  /** Full-page boards scroll inside a tall frame; pop-up boards grow with their cards. */
  tall?: boolean;
}) {
  const [over, setOver] = useState<string | null>(null);
  return (
    <div className="tm-e overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
      <div className={`tm-scroll overflow-auto ${tall ? "max-h-[calc(100vh-330px)] min-h-[360px]" : ""}`}>
        <div className="tm-kwrap">
          <div className="tm-kan">
            {columns.map((c) => (
              <div key={c.key} className={`tm-kcol ${over === c.key ? "over" : ""}`} style={{ ["--c" as string]: c.color, minHeight: tall ? undefined : 160 }}
                onDragOver={onDropCard ? (e) => { e.preventDefault(); setOver(c.key); } : undefined}
                onDragLeave={onDropCard ? () => setOver((o) => (o === c.key ? null : o)) : undefined}
                onDrop={onDropCard ? (e) => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData("text/x-board-card"); if (id) onDropCard(c.key, id); } : undefined}>
                <div className="tm-kh">
                  <span><GroupLabel text={c.label} color={c.color} /></span>
                  <span className="tm-n">{c.items.length}</span>
                </div>
                <div className="tm-kbody">
                  {c.items.map((item) => {
                    const k = keyOf(item);
                    return (
                      <article key={k} role={onOpen ? "button" : undefined} tabIndex={onOpen ? 0 : undefined}
                        draggable={Boolean(onDropCard)} onDragStart={onDropCard ? (e) => e.dataTransfer.setData("text/x-board-card", k) : undefined}
                        onClick={onOpen ? () => onOpen(item) : undefined} onKeyDown={onOpen ? (e) => { if (e.key === "Enter") onOpen(item); } : undefined}
                        className={`tm-kcard tm-kc2 ${onOpen ? "cursor-pointer" : ""} ${activeKey === k ? "is-picked" : ""}`}>
                        {card(item)}
                      </article>
                    );
                  })}
                  {c.items.length === 0 && <div className="tm-kempty">{empty}</div>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
