/*
 * Customize's pop-up preview with a real task of this template in it: its title, details, lights, subtasks, notes,
 * files, rules, tags and activity, each tab in the view the design gives it. Only the Task Template's editor passes a
 * task (template data, never Task Management's); without one the drawing keeps its plain bars.
 * What the template has nowhere (files, activity, reports…) shows as a few example rows marked "Example", never empty.
 */
import type { CSSProperties, ReactNode } from "react";
import { Check, ExternalLink, FileText, Film, Image as ImageIcon, Link2 } from "lucide-react";
import { listName, peopleOf, shortDate, stepStatus, timeAgo, type ActivityEntry, type Asset, type ChecklistItem, type Step, type TaskDetail } from "../../task_management/model";
import { PRIORITY_COLOR, STATUS_COLOR } from "../../task_management/ui";
import { ACCENTS, CUSTOM_KINDS, DETAIL_FIELDS, safeUrl, type CustomBlock, type PopupTab, type TaskDesign } from "./design";

const tint = (color?: string): CSSProperties => ({ ["--c" as string]: color ?? "rgb(var(--accent))" });
const Pill = ({ text, color }: { text: string; color?: string }) => <span className="td-ps-pill" style={tint(color)}>{text}</span>;
const Eg = () => <small className="td-ps-eg">Example</small>;
const Tick = ({ on }: { on: boolean }) => <i className={`td-ps-tick${on ? " on" : ""}`}>{on && <Check size={9} strokeWidth={3} />}</i>;
// A board status id ("in_progress") in words, and a colour from what it means.
const statusWords = (status: string) => (/_/.test(status) || status === status.toLowerCase() ? status.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase()) : status);
const statusColor = (status: string) => STATUS_COLOR[status]
  ?? ([[/done|complete|approved/i, "#00B884"], [/progress|working|doing/i, "#4466FF"], [/block|stuck|reject/i, "#E5484D"], [/review|pending|wait/i, "#F7A41D"]] as const).find(([test]) => test.test(status))?.[1]
  ?? "#87909E";
const priorityColor = (value: string | null | undefined) => PRIORITY_COLOR[(["Urgent", "High", "Medium", "Low"] as const).find((level) => level.toLowerCase() === (value ?? "").toLowerCase()) ?? "Low"];
const fileIcon = (asset: Asset) => (asset.kind === "images" ? <ImageIcon size={12} /> : asset.kind === "videos" ? <Film size={12} /> : /docs\.google|\.pdf/i.test(asset.url) ? <FileText size={12} /> : <Link2 size={12} />);
const fileKind = (asset: Asset) => (asset.kind === "images" ? "Image" : asset.kind === "videos" ? "Video" : /spreadsheets/i.test(asset.url) ? "Google Sheet" : /docs\.google/i.test(asset.url) ? "Google Doc" : "Link");

// Examples, for what this template has nowhere.
const EXAMPLE_STEPS: Step[] = [
  { id: "e1", text: "Steam and prep", done: true, status: "Done" }, { id: "e2", text: "Front shot", done: true, status: "Done" },
  { id: "e3", text: "Back shot", done: false, status: "Working on it" }, { id: "e4", text: "Detail close-ups", done: false, status: "Open" },
];
const EXAMPLE_RULES: ChecklistItem[] = [{ id: "e1", text: "Colour checked against the swatch", done: true }, { id: "e2", text: "Tags removed before the shoot", done: false }];
const EXAMPLE_FILES: Asset[] = [
  { id: "e1", name: "Shot list", kind: "source", isVideo: false, url: "https://docs.google.com/spreadsheets/d/example" },
  { id: "e2", name: "Front view.jpg", kind: "images", isVideo: false, url: "https://example.com/front.jpg" },
  { id: "e3", name: "Detail close-up.jpg", kind: "images", isVideo: false, url: "https://example.com/detail.jpg" },
  { id: "e4", name: "Styling notes", kind: "source", isVideo: false, url: "https://docs.google.com/document/d/example" },
];
const exampleActivity = (person: string): ActivityEntry[] => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const entry = (id: string, kind: ActivityEntry["kind"], actor: string, body: string, hours: number): ActivityEntry => ({ id, kind, actor, body, step_id: "", created_at: ago(hours), edited_at: null, can_edit: false });
  return [
    entry("e1", "comment", person, "Front shot done, uploading the rest now.", 2), entry("e2", "event", person, "moved the task to In progress", 5),
    entry("e3", "comment", "Admin", "Keep the white background for every shot.", 26), entry("e4", "event", "Admin", "added the tag new arrival", 50),
  ];
};

function StepRows({ steps, max }: { steps: Step[]; max: number }) {
  return (
    <span className="td-ps-list">
      {steps.slice(0, max).map((step) => (
        <span key={step.id} className="td-ps-row"><Tick on={step.done} /><span className="td-ps-text">{step.text}</span><Pill text={stepStatus(step)} color={STATUS_COLOR[stepStatus(step)]} /></span>
      ))}
    </span>
  );
}

/** Items in columns by their status, like a board: at most three columns, three cards each. */
function Columns<T extends { id: string; text: string }>({ items, column, order }: { items: T[]; column: (item: T) => string; order: string[] }) {
  const columns = order.filter((name) => items.some((item) => column(item) === name)).slice(0, 3);
  return (
    <span className="td-ps-cols">
      {columns.map((name) => {
        const inColumn = items.filter((item) => column(item) === name);
        return (
          <span key={name} className="td-ps-col">
            <span className="td-ps-colhead"><Pill text={name} color={STATUS_COLOR[name]} /><small>{inColumn.length}</small></span>
            {inColumn.slice(0, 3).map((item) => <span key={item.id} className="td-ps-card">{item.text}</span>)}
          </span>
        );
      })}
    </span>
  );
}

function Files({ assets, cards, max }: { assets: Asset[]; cards: boolean; max: number }) {
  return (
    <span className={cards ? "td-ps-tiles" : "td-ps-list"}>
      {assets.slice(0, max).map((asset) => (
        <span key={asset.id} className={cards ? "td-ps-tile" : "td-ps-row"}>
          <span className="td-ps-ficon">{fileIcon(asset)}</span><span className="td-ps-text">{asset.name || "Untitled"}</span><small>{fileKind(asset)}</small>
        </span>
      ))}
    </span>
  );
}

/** Simple example rows: what the tab lists, in words. */
const Lines = ({ rows }: { rows: [string, string][] }) => (
  <span className="td-ps-list">{rows.map(([text, note]) => <span key={text} className="td-ps-row"><span className="td-ps-text">{text}</span><small>{note}</small></span>)}</span>
);

function CustomContent({ block }: { block: CustomBlock }) {
  const lines = block.text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (block.kind === "link") return <span className="td-ps-link"><ExternalLink size={11} />{block.text.trim() || (safeUrl(block.url) ? "Open" : "Add a link")}</span>;
  if (!lines.length) return <span className="td-ps-note">{block.kind === "steps" ? "Its steps, one per line, show here." : "What you write shows here."}</span>;
  return block.kind === "steps"
    ? <span className="td-ps-steps">{lines.slice(0, 5).map((line, index) => <span key={index}><b>{index + 1}</b>{line}</span>)}</span>
    : <span className="td-ps-note">{block.text}</span>;
}

function CustomBox({ block }: { block: CustomBlock }) {
  return (
    <span className="td-ps-block" style={tint(ACCENTS.find((item) => item.value === block.color)?.swatch)}>
      <small>{block.title}</small><CustomContent block={block} />
    </span>
  );
}

/** The open tab's content, drawn from the task. big: the maximised preview, with room for more rows. */
export function SampleBody({ design, sample, open, custom, inOverview, label, big }: {
  design: TaskDesign; sample: TaskDetail; open: string; custom: CustomBlock[]; inOverview: PopupTab[];
  label: (id: string) => string | undefined; big: boolean;
}) {
  const task = sample.task;
  const rows = big ? 8 : 4;
  const person = peopleOf(task.assigned_user)[0] || "Abhishek";
  const own = [...sample.files.source, ...sample.files.images, ...sample.files.videos];
  const files = own.length ? own : EXAMPLE_FILES;
  const steps = sample.steps.length ? sample.steps : EXAMPLE_STEPS;
  const rules = sample.checklist.length ? sample.checklist : EXAMPLE_RULES;
  const lights = task.traffic_lights?.length ? task.traffic_lights : [{ id: "e1", text: "On track", color: "#00C875" }, { id: "e2", text: "Waiting on sample", color: "#FDAB3D" }];
  const tags = task.tags.length ? task.tags : ["new arrival", "photo"];
  const activity = sample.activity.length ? sample.activity : exampleActivity(person);
  const shows = (part: string) => design.sections?.[part as keyof NonNullable<TaskDesign["sections"]>] !== false;
  const value = (field: string): ReactNode => {
    switch (field) {
      case "status": { const status = task.status || task.manual_status || "Open"; return <Pill text={statusWords(status)} color={statusColor(status)} />; }
      case "assignee": return peopleOf(task.assigned_user).join(", ") || task.bot_name || "—";
      case "priority": return task.priority ? <span className="td-ps-prio" style={tint(priorityColor(task.priority))}>⚑ {task.priority}</span> : "—";
      case "start-end": return task.start_date || task.end_date ? `${shortDate(task.start_date) || "…"} – ${shortDate(task.end_date) || "…"}` : "—";
      case "due-date": return shortDate(task.due_date) || "—";
      case "list": return listName(task.board_list ?? "") || "—";
      case "style": return task.style || "—";
      case "content-type": return task.content_type || "—";
      default: return "—";
    }
  };
  const example = (real: boolean) => !real && <Eg />;
  const tab = (id: string, compact: boolean): ReactNode => {
    const max = compact ? 3 : rows;
    switch (id) {
      case "steps": return <>{example(sample.steps.length > 0)}{design.views?.steps === "board"
        ? <Columns items={steps} column={(step) => stepStatus(step)} order={["Open", "Working on it", "Stuck", "Done"]} />
        : <StepRows steps={steps} max={max} />}</>;
      case "checklist": return <>{example(sample.checklist.length > 0)}{design.views?.checklist === "board"
        ? <Columns items={rules} column={(item) => (item.done ? "Done" : "Open")} order={["Open", "Done"]} />
        : <span className="td-ps-list">{rules.slice(0, max).map((item) => <span key={item.id} className="td-ps-row"><Tick on={item.done} /><span className="td-ps-text">{item.text}</span></span>)}</span>}</>;
      case "files": return <>{example(own.length > 0)}<Files assets={files} cards={design.views?.files === "cards"} max={big ? 6 : 4} /></>;
      case "tags": return <>{example(task.tags.length > 0)}<span className="td-ps-chips">{tags.map((tag) => <span key={tag} className="td-ps-chip">{tag}</span>)}</span></>;
      case "activity": {
        const kind = design.views?.activity ?? "all";
        const shown = activity.filter((entry) => kind === "all" || (kind === "comments" ? entry.kind === "comment" : entry.kind !== "comment"));
        const ordered = design.views?.order === "oldest" ? [...shown].reverse() : shown;
        return (
          <>{example(sample.activity.length > 0)}
            <span className="td-ps-list">
              {ordered.slice(0, max).map((entry) => (
                <span key={entry.id} className={`td-ps-act${entry.kind === "comment" ? " talk" : ""}`}>
                  <i className="td-ps-avatar">{(entry.actor || "?").slice(0, 1).toUpperCase()}</i>
                  <span className="td-ps-text"><b>{entry.actor || "Someone"}</b> {entry.body}</span><small>{timeAgo(entry.created_at)}</small>
                </span>
              ))}
            </span>
          </>
        );
      }
      case "stepboard": return <>{example(sample.steps.length > 0)}<Columns items={steps} column={(step) => stepStatus(step)} order={["Open", "Working on it", "Stuck", "Done"]} /></>;
      case "tree": return <>{example(sample.steps.length > 0)}<span className="td-ps-list">{steps.slice(0, max).flatMap((step) => [
        <span key={step.id} className="td-ps-row"><Tick on={step.done} /><span className="td-ps-text">{step.text}</span></span>,
        ...(step.subtasks ?? []).slice(0, 2).map((child) => <span key={child.id} className="td-ps-row sub"><Tick on={child.done} /><span className="td-ps-text">{child.text}</span></span>),
      ])}</span></>;
      case "path": return <>{example(sample.steps.length > 0)}<span className="td-ps-path">{steps.slice(0, 5).map((step, index) => <span key={step.id} className={step.done ? "done" : ""}><b>{index + 1}</b>{step.text}</span>)}</span></>;
      case "status": {
        const counts = ["Open", "Working on it", "Stuck", "Done"].map((name) => [name, steps.filter((step) => stepStatus(step) === name).length] as const);
        return <>{example(sample.steps.length > 0)}<span className="td-ps-chips">{counts.map(([name, count]) => <span key={name} className="td-ps-count" style={tint(STATUS_COLOR[name])}><b>{count}</b>{name}</span>)}</span></>;
      }
      case "fresh": return <span className="td-ps-note">Changed {timeAgo(task.updated_at) || "today"}{task.updated_at ? ` · ${shortDate(task.updated_at)}` : ""}</span>;
      case "pics": case "proof": {
        const images = sample.files.images.length ? sample.files.images : EXAMPLE_FILES.filter((asset) => asset.kind === "images");
        return <>{example(sample.files.images.length > 0)}<Files assets={images} cards={id === "pics"} max={big ? 6 : 3} /></>;
      }
      case "tools": return <><Eg /><Lines rows={[["Background remover", "Cuts out the product"], ["Image resizer", "2000 px for Shopify"]]} /></>;
      case "reports": return task.run
        ? <span className="td-ps-note">Last run: {task.run.state}{task.run.progress != null ? ` · ${task.run.progress}%` : ""}</span>
        : <><Eg /><Lines rows={[["Run 3 · Done", "12 images · 2m"], ["Run 2 · Done", "9 images · 3m"]]} /></>;
      case "report": return <><Eg /><Lines rows={[[`Today · ${person}`, "12 photos edited · proof"], [`Yesterday · ${person}`, "8 photos shot"]]} /></>;
      default: return null;
    }
  };

  const block = custom.find((item) => `custom:${item.id}` === open);
  if (block) return <span className="td-ps-own" style={tint(ACCENTS.find((item) => item.value === block.color)?.swatch)}><small>{CUSTOM_KINDS.find((kind) => kind.value === block.kind)?.label}</small><CustomContent block={block} /></span>;
  if (open !== "overview") return <>{tab(open, false)}</>;

  // The Overview, with its parts, details and the blocks placed in it.
  const fields = DETAIL_FIELDS.filter((field) => design.fields?.[field.value] !== false);
  const one = design.split === "stacked" || !shows("subtasks") || !shows("notes");
  return (
    <>
      {custom.filter((item) => item.place === "top").map((item) => <CustomBox key={item.id} block={item} />)}
      {shows("lights") && <span className="td-ps-chips">{lights.map((light) => <Pill key={light.id} text={light.text} color={light.color} />)}{example(Boolean(task.traffic_lights?.length))}</span>}
      {shows("details") && fields.length > 0 && (
        <span className="td-ps-fields">{fields.map((field) => <span key={field.value} className="td-ps-field"><small>{field.label}</small><span>{value(field.value)}</span></span>)}</span>
      )}
      {(shows("subtasks") || shows("notes")) && (
        <span className={`td-ps-split${one ? " one" : ""}`}>
          {shows("subtasks") && <span className="td-ps-box"><small>Subtasks {sample.steps.length ? `${task.steps_done}/${task.steps_total}` : ""}{example(sample.steps.length > 0)}</small><StepRows steps={steps} max={big ? 4 : 3} /></span>}
          {shows("notes") && <span className="td-ps-box"><small>{task.note_title || "Notes"}{example(Boolean(task.note))}</small><span className="td-ps-note">{task.note || "Shoot on the white wall, natural light."}</span></span>}
        </span>
      )}
      {shows("files") && <span className="td-ps-box"><small>Files {own.length || ""}{example(own.length > 0)}</small><Files assets={files} cards={false} max={2} /></span>}
      {custom.filter((item) => item.place === "bottom").map((item) => <CustomBox key={item.id} block={item} />)}
      {inOverview.map((item) => <span key={item.id} className="td-ps-box"><small>{label(item.id)}</small>{tab(item.id, true)}</span>)}
    </>
  );
}
