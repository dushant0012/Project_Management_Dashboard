import { PopupHeader } from "../ui/PopupHeader";
import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useState, useRef, useEffect, useMemo } from "react";
import {
  Activity,
  ArrowUp,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Film,
  FolderArchive,
  Image as ImageIcon,
  Info,
  Link as LinkIcon,
  
  MessageSquare,
  Mic,
  MoreHorizontal,
  Paperclip,
  Pause,
  Play,
  Plus,
  Send,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TrendingDown,
  TrendingUp,
  User,
  X,
} from "lucide-react";


import { api } from "../../lib/api";

/**
 * Viktor Chat tab — wired to the AI Assistant backend (/api/ai-assistant/*).
 * Sessions (conversations), messages, and attachments are persisted per-user
 * by the backend. Local files/recordings are uploaded through
 * /ai-assistant/attachments before sending.
 */

type ChatRole = "user" | "assistant";
type ResponseStage = "sending" | "analyzing" | "waiting";

interface ChatAttachment {
  id: number | string;
  kind: "image" | "video" | "audio" | "document" | "archive" | "spreadsheet" | "link";
  name: string;
  url: string;
  isLocal: boolean;
  duration?: number;
  mime?: string;
  extracted_text?: string;
  note?: string;
  byte_size?: number;
  transcriptionStatus?: "resolving" | "uploading" | "transcribing" | "ready" | "error";
  transcriptionError?: string;
  transcriptionRequestId?: string;
  transcriptDraft?: string;
}

interface ChatMessage {
  id: number | string;
  dbId?: number;
  role: ChatRole;
  content: string;
  time: string;
  attachments: ChatAttachment[];
  steps?: { title: string; description: string }[];
  outro?: string;
  failed?: boolean;
  metadata?: Record<string, any>;
}

interface SessionUsageCall {
  sequence: number;
  inputTokens: number;
  outputTokens: number;
  credits: number | null;
  costUsd: number | null;
  costSource: string;
  durationMs: number | null;
}

interface SessionToolCall {
  round: number;
  tool: string;
  section: string;
  source: string;
  ok: boolean;
  durationMs: number | null;
}

interface SessionTelemetryTurn {
  id: string | number;
  time: string;
  model: string;
  turnId: string;
  calls: SessionUsageCall[];
  tools: SessionToolCall[];
}

interface ConversationSummary {
  id: number;
  title: string;
  summary?: string | null;
  updated_at?: string;
  message_count?: number;
}

interface ViktorChatTabProps {
  auth: {
    user: any;
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
  };
  onClose?: () => void;
}

let nextId = 1;

const createTranscriptRequestId = () => (
  globalThis.crypto?.randomUUID?.()
  || `transcript-${Date.now()}-${Math.random().toString(36).slice(2)}`
);

const nowTime = () =>
  new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const RESPONSE_STAGE_COPY: Record<ResponseStage, { title: string; detail: string }> = {
  sending: {
    title: "Sending your request…",
    detail: "Preparing the conversation and attachments.",
  },
  analyzing: {
    title: "Viktor is processing your request…",
    detail: "Analyzing the relevant dashboard data.",
  },
  waiting: {
    title: "Viktor is still working…",
    detail: "This request is taking a little longer, but the response is on the way.",
  },
};

const URL_RE = /^https?:\/\/\S+$/i;
const supportedVideoLinkProvider = (value: string): "loom" | "awesomescreenshot" | null => {
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if ((host === "loom.com" || host === "www.loom.com") && /^\/(share|embed|video)\//i.test(parsed.pathname)) return "loom";
    if ((host === "awesomescreenshot.com" || host === "www.awesomescreenshot.com") && /^\/video\//i.test(parsed.pathname)) return "awesomescreenshot";
  } catch {
    return null;
  }
  return null;
};

const sharedVideoLinkIdentity = (value: string) => {
  try {
    const parsed = new URL(value);
    return `${parsed.hostname.toLowerCase().replace(/\.$/, "")}${parsed.pathname.replace(/\/$/, "")}`;
  } catch {
    return value.trim();
  }
};

const detectFileKind = (mimeOrName: string): ChatAttachment["kind"] => {
  const lower = (mimeOrName || "").toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://") || lower === "text/uri-list") return "link";
  if (lower.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(lower)) return "image";
  if (lower.startsWith("video/")) return "video";
  if (lower.startsWith("audio/")) return "audio";
  if (/\.(mp4|webm|mov|m4v|avi|mkv)$/i.test(lower)) return "video";
  if (/\.(mp3|wav|ogg|m4a|opus|aac|flac)$/i.test(lower)) return "audio";
  if (lower.includes("sheet") || lower.includes("excel") || /\.(xlsx|xls|csv)$/i.test(lower)) return "spreadsheet";
  if (lower.includes("zip") || lower.includes("tar") || lower.includes("rar") || lower.includes("archive") || /\.(zip|rar|7z|tar|gz)$/i.test(lower)) return "archive";
  if (lower.includes("pdf") || lower.includes("word") || lower.includes("document") || lower.includes("text") || /\.(pdf|docx|doc|txt|md|rtf|json|xml|html)$/i.test(lower)) return "document";
  return "document";
};

const canonicalUploadMime = (mime: string | undefined, kind: ChatAttachment["kind"], name: string) => {
  const baseMime = (mime || "").split(";", 1)[0].trim().toLowerCase();
  if (baseMime) return baseMime;

  const extension = name.toLowerCase().split(".").pop() || "";
  const knownMimes: Record<string, string> = {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/m4a",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    aac: "audio/aac",
    flac: "audio/flac",
    webm: kind === "audio" ? "audio/webm" : "video/webm",
    mp4: "video/mp4",
    mov: "video/quicktime",
    m4v: "video/mp4",
    avi: "video/x-msvideo",
    mkv: "video/webm",
  };
  return knownMimes[extension] || "application/octet-stream";
};

const prepareFileForUpload = (file: File, kind: ChatAttachment["kind"]) => {
  const canonicalMime = canonicalUploadMime(file.type, kind, file.name);
  return file.type === canonicalMime
    ? file
    : new File([file], file.name, { type: canonicalMime, lastModified: file.lastModified });
};

const prettyName = (url: string) => {
  try {
    const path = new URL(url).pathname.split("/").filter(Boolean).pop();
    return decodeURIComponent(path || url);
  } catch {
    return url;
  }
};

const fmtClock = (totalSeconds: number) => {
  const m = Math.floor(totalSeconds / 60);
  const s = Math.floor(totalSeconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};

const isImageFile = (file: File) => file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(file.name);
const isAudioFile = (file: File) => file.type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|webm|opus)$/i.test(file.name);

/** "Today, 4:20 PM" / "Yesterday, 9:03 AM" / "Sep 21, 2:14 PM" — same style as the AI Assistant page. */
const formatSessionTime = (value?: string) => {
  if (!value) return "";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const sameLocalDate = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
  if (sameLocalDate(date, now)) return `Today, ${time}`;
  if (sameLocalDate(date, yesterday)) return `Yesterday, ${time}`;
  const dateLabel = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  }).format(date);
  return `${dateLabel}, ${time}`;
};

/** Map a backend ai_assistant_messages row into the local ChatMessage shape. */
const messageFromDb = (msg: any): ChatMessage => {
  const raw = Array.isArray(msg.metadata?.attachments) ? msg.metadata.attachments : [];
  const attachments: ChatAttachment[] = raw.map((item: any, index: number) => {
    const url = String(item.url || "");
    const mime = String(item.mime || item.mime_type || "");
    const name = String(item.filename || item.name || prettyName(url) || "Attachment");
    const kind = detectFileKind(mime || name || url);
    return {
      id: `${msg.id}-${index}`,
      kind,
      name,
      url,
      isLocal: false,
      mime,
      extracted_text: item.extracted_text,
      note: item.note,
      byte_size: item.byte_size,
    };
  });
  return {
    id: `db-${msg.id}`,
    dbId: msg.id,
    role: msg.role === "assistant" ? "assistant" : "user",
    content: String(msg.content || ""),
    time: formatSessionTime(msg.created_at) || nowTime(),
    attachments,
    metadata: msg.metadata && typeof msg.metadata === "object" ? msg.metadata : undefined,
  };
};

const metricNumber = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const optionalMetricNumber = (value: unknown) => {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const buildSessionTelemetry = (messages: ChatMessage[]): SessionTelemetryTurn[] => (
  messages.flatMap((message) => {
    if (message.role !== "assistant" || !message.metadata) return [];
    const viktor = message.metadata.viktor && typeof message.metadata.viktor === "object"
      ? message.metadata.viktor
      : {};
    const rawCalls = Array.isArray(viktor.usage) ? viktor.usage : [];
    const rawTools = Array.isArray(message.metadata.tool_calls) ? message.metadata.tool_calls : [];
    if (rawCalls.length === 0 && rawTools.length === 0) return [];

    const calls: SessionUsageCall[] = rawCalls.map((call: any, index: number) => {
      const costSource = String(call?.cost_source || "unavailable");
      return {
        sequence: metricNumber(call?.sequence) || index + 1,
        inputTokens: metricNumber(call?.input_tokens),
        outputTokens: metricNumber(call?.output_tokens),
        credits: call?.credits == null ? null : metricNumber(call.credits),
        costUsd: costSource === "unavailable" || call?.cost_usd == null ? null : metricNumber(call.cost_usd),
        costSource,
        durationMs: optionalMetricNumber(call?.duration_ms),
      };
    });
    const tools: SessionToolCall[] = rawTools.map((tool: any) => ({
      round: metricNumber(tool?.round) || 1,
      tool: String(tool?.tool || tool?.name || "Unknown tool"),
      section: String(tool?.section || (Array.isArray(tool?.sections) ? tool.sections.join(", ") : "")),
      source: String(Array.isArray(tool?.source) ? tool.source.join(", ") : tool?.source || ""),
      ok: tool?.ok !== false,
      durationMs: optionalMetricNumber(tool?.duration_ms),
    }));
    return [{
      id: message.id,
      time: message.time,
      model: String(viktor.model || "viktor"),
      turnId: String(viktor.turn_id || ""),
      calls,
      tools,
    }];
  })
);

const formatLatency = (milliseconds: number) => (
  milliseconds >= 1000 ? `${(milliseconds / 1000).toFixed(2)}s` : `${Math.round(milliseconds)}ms`
);

const formatUsd = (value: number) => `$${value < 0.01 ? value.toFixed(6) : value.toFixed(4)}`;

function SessionTelemetryDialog({
  title,
  turns,
  onClose,
}: {
  title: string;
  turns: SessionTelemetryTurn[];
  onClose: () => void;
}) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const calls = turns.flatMap((turn) => turn.calls);
  const tools = turns.flatMap((turn) => turn.tools);
  const knownCost = calls.reduce((sum, call) => sum + (call.costUsd ?? 0), 0);
  const knownCostCalls = calls.filter((call) => call.costUsd != null);
  const hasUnavailableCost = calls.some((call) => call.costUsd == null);
  const modelDurations = calls.flatMap((call) => call.durationMs == null ? [] : [call.durationMs]);
  const toolDurations = tools.flatMap((tool) => tool.durationMs == null ? [] : [tool.durationMs]);
  const modelLatency = modelDurations.reduce((sum, duration) => sum + duration, 0);
  const toolLatency = toolDurations.reduce((sum, duration) => sum + duration, 0);
  const totalLatency = modelLatency + toolLatency;
  const inputTokens = calls.reduce((sum, call) => sum + call.inputTokens, 0);
  const outputTokens = calls.reduce((sum, call) => sum + call.outputTokens, 0);
  const callRows = turns.flatMap<{
    turn: SessionTelemetryTurn;
    turnIndex: number;
    call: SessionUsageCall | null;
    callTools: SessionToolCall[];
  }>((turn, turnIndex) => {
    if (!turn.calls.length) return [{ turn, turnIndex, call: null, callTools: turn.tools }];
    return turn.calls.map(call => ({
      turn,
      turnIndex,
      call,
      callTools: turn.tools.filter(tool => tool.round === call.sequence),
    }));
  });

  return (
    <div
      className="tdo-dialog-scrim fixed inset-0 z-[90] flex justify-end bg-slate-950/45 backdrop-blur-[1px]"
      onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}
    >
      <aside role="dialog" aria-modal="true" aria-label="Session usage and performance" className="flex h-full w-full max-w-3xl flex-col overflow-hidden border-l border-slate-200 bg-slate-50 shadow-2xl dark:border-dark-border dark:bg-dark-bg">
        <PopupHeader crumbs="Viktor session activity" kind={<span className="tm-pillbtn"><Activity size={14} />Usage</span>} title={<h2 className="tm-ttl">Usage &amp; performance</h2>} subtitle={title} review={{ kind: "session_usage", label: "Session usage" }} actions={<>          <button autoFocus type="button" aria-label="Close session usage" onClick={onClose} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-dark-bg3 dark:hover:text-slate-200">
            <X className="h-4 w-4" />
          </button>
</>} />

        <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50 p-3 dark:border-dark-border dark:bg-dark-bg sm:grid-cols-5">
          {[
            ["Viktor calls", calls.length.toLocaleString()],
            ["Tool calls", tools.length.toLocaleString()],
            ["Input tokens", inputTokens.toLocaleString()],
            ["Output tokens", outputTokens.toLocaleString()],
            ["Total latency", modelDurations.length || toolDurations.length ? formatLatency(totalLatency) : "Not recorded"],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
              <div className="text-[8px] font-semibold uppercase tracking-[0.12em] text-slate-400">{label}</div>
              <div className="mt-1 text-base font-semibold tabular-nums text-slate-800 dark:text-slate-100">{value}</div>
            </div>
          ))}
          {knownCostCalls.length > 0 && (
            <div className="col-span-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2.5 dark:border-indigo-900/60 dark:bg-indigo-950/30 sm:col-span-5">
              <div className="text-[8px] font-semibold uppercase tracking-[0.12em] text-indigo-500">Provider-reported cost</div>
              <div className="mt-1 flex items-center gap-2 text-base font-semibold text-indigo-800 dark:text-indigo-200">
                {formatUsd(knownCost)}
                {hasUnavailableCost && <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-300">Partial — provider omitted cost for some calls</span>}
              </div>
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-4 dark:bg-dark-bg">
          {turns.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-300 px-4 py-10 text-center text-xs text-slate-500 dark:border-dark-border dark:text-slate-400">
              No usage data is available for this session yet.
            </div>
          )}
          {turns.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
              <ColorableTable id="ViktorChatTab-1"><table className="w-full min-w-[820px] border-collapse text-left">
                <thead className="bg-slate-50 dark:bg-dark-bg3">
                  <tr className="text-[8px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                    {['Response', 'Tools', 'Status', 'Input tokens', 'Output tokens', 'Total latency'].map(label => (
                      <th key={label} className="border-b border-slate-200 px-3 py-2.5 dark:border-dark-border">{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-dark-border">
                  {callRows.map(({ turn, turnIndex, call, callTools }) => {
                    const durations = [call, ...callTools].flatMap(item => item?.durationMs == null ? [] : [item.durationMs]);
                    const toolNames = [...new Set(callTools.map(tool => tool.tool))];
                    const failed = callTools.some(tool => !tool.ok);
                    return (
                      <tr key={`${turn.id}-${call?.sequence || 'legacy'}`} className="align-middle transition-colors hover:bg-slate-50/80 dark:hover:bg-dark-bg3/50">
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <div className="text-[11px] font-semibold text-slate-900 dark:text-white">Response {turnIndex + 1}</div>
                          <div className="mt-1 text-[8px] text-slate-400">{call ? `Call ${call.sequence} · ` : ''}{turn.model} · {turn.time}{turn.turnId ? ` · ${turn.turnId.slice(0, 8)}` : ''}</div>
                        </td>
                        <td className="max-w-64 px-3 py-2.5">
                          <div className="flex max-w-64 items-center gap-1 overflow-hidden" title={toolNames.join(', ')}>
                            {toolNames.length ? toolNames.slice(0, 2).map(tool => (
                              <span key={tool} className="max-w-24 truncate rounded-md border border-indigo-100 bg-indigo-50 px-1.5 py-1 text-[8px] font-semibold text-indigo-700 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300">{tool}</span>
                            )) : <span className="text-[10px] text-slate-400">No tools</span>}
                            {toolNames.length > 2 && <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1 text-[8px] font-semibold text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-300"><Plus className="h-2.5 w-2.5" />{toolNames.length - 2}</span>}
                          </div>
                          <div className="mt-1 text-[8px] text-slate-400">{callTools.length.toLocaleString()} tool {callTools.length === 1 ? 'call' : 'calls'}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <span className={`inline-flex rounded-full px-2 py-1 text-[9px] font-semibold ring-1 ring-inset ${failed ? 'bg-rose-50 text-rose-700 ring-rose-600/15 dark:bg-rose-950/40 dark:text-rose-300' : 'bg-emerald-50 text-emerald-700 ring-emerald-600/15 dark:bg-emerald-950/40 dark:text-emerald-300'}`}>{failed ? 'Failed' : 'Completed'}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-[10px] font-semibold tabular-nums text-slate-700 dark:text-slate-200">{call ? call.inputTokens.toLocaleString() : 'Not recorded'}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-[10px] font-semibold tabular-nums text-slate-700 dark:text-slate-200">{call ? call.outputTokens.toLocaleString() : 'Not recorded'}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-[10px] font-semibold tabular-nums text-slate-700 dark:text-slate-200">{durations.length ? formatLatency(durations.reduce((sum, duration) => sum + duration, 0)) : 'Not recorded'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table></ColorableTable>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

const extractSpokenTranscript = (content?: string) => {
  if (!content) return "";
  const transcriptMarker = /##\s*Spoken(?:\s+(?:Audio|Video))?\s+Transcript(?:\s*\/\s*Subtitles)?:\s*/i;
  const transcriptStart = content.search(transcriptMarker);
  if (transcriptStart < 0) return "";

  return content.slice(transcriptStart).replace(transcriptMarker, "").trim();
};

const userFacingMessageContent = (content: string) => extractSpokenTranscript(content) || content;

const removeTranscriptFromComposer = (content: string, transcript: string) => {
  const cleanTranscript = transcript.trim();
  if (!cleanTranscript) return content;
  const transcriptIndex = content.indexOf(cleanTranscript);
  if (transcriptIndex < 0) return content;

  const before = content.slice(0, transcriptIndex).trimEnd();
  const after = content.slice(transcriptIndex + cleanTranscript.length).trimStart();
  return [before, after].filter(Boolean).join("\n\n");
};

const transcriptionErrorFromNote = (note?: string) => {
  const detail = (note || "").trim();
  if (/not configured/i.test(detail)) return "Transcription is not configured on the server.";
  if (/no speech|could not process/i.test(detail)) return "No speech was detected, or this recording could not be processed.";
  return detail || "The media uploaded, but no transcript was returned.";
};

/** Map a local pending attachment into the payload shape the backend accepts. */
const attachmentPayload = (attachment: ChatAttachment) => {
  let fallbackMime = "application/octet-stream";
  if (attachment.kind === "image") fallbackMime = "image/*";
  else if (attachment.kind === "video") fallbackMime = "video/*";
  else if (attachment.kind === "audio") fallbackMime = "audio/webm";
  else if (attachment.kind === "document") fallbackMime = "application/pdf";
  else if (attachment.kind === "spreadsheet") fallbackMime = "text/csv";
  else if (attachment.kind === "archive") fallbackMime = "application/zip";
  else if (attachment.kind === "link") fallbackMime = "text/uri-list";

  return {
    id: attachment.id,
    url: attachment.url,
    filename: attachment.name,
    mime: attachment.mime || fallbackMime,
    extracted_text: attachment.extracted_text,
    note: attachment.note,
    byte_size: attachment.byte_size,
  };
};

function AttachmentIcon({ kind, className = "w-3.5 h-3.5" }: { kind: ChatAttachment["kind"]; className?: string }) {
  switch (kind) {
    case "image":
      return <ImageIcon className={`${className} text-emerald-500`} />;
    case "video":
      return <Film className={`${className} text-violet-500`} />;
    case "spreadsheet":
      return <FileSpreadsheet className={`${className} text-emerald-600`} />;
    case "archive":
      return <FolderArchive className={`${className} text-amber-500`} />;
    case "document":
      return <FileText className={`${className} text-blue-500`} />;
    case "link":
      return <LinkIcon className={`${className} text-indigo-500`} />;
    default:
      return <FileText className={`${className} text-slate-500`} />;
  }
}

function MediaTranscriptionStatus({
  attachment,
  onRetry,
}: {
  attachment: ChatAttachment;
  onRetry: () => void;
}) {
  if (attachment.transcriptionStatus === "resolving") {
    return (
      <div className="mt-1 flex items-center gap-1.5 text-[10px] font-semibold text-violet-600 dark:text-violet-300">
        <Clock className="h-3 w-3" />
        Resolving shared video…
      </div>
    );
  }

  if (attachment.transcriptionStatus === "uploading" || attachment.transcriptionStatus === "transcribing") {
    const label = attachment.transcriptionStatus === "uploading"
      ? `Uploading ${attachment.kind}…`
      : `Transcribing ${attachment.kind}…`;
    return (
      <div className="mt-1 flex items-center gap-1.5 text-[10px] font-semibold text-violet-600 dark:text-violet-300">
        <Clock className="h-3 w-3" />
        {label}
      </div>
    );
  }

  if (attachment.transcriptionStatus === "error") {
    return (
      <div className="mt-1 flex items-center gap-2 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
        <span>{attachment.transcriptionError || "Transcription failed."}</span>
        <button type="button" onClick={onRetry} className="shrink-0 underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-100">
          Retry
        </button>
      </div>
    );
  }

  if (attachment.transcriptionStatus === "ready") {
    return (
      <div className="mt-1 flex items-center gap-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
        <Check className="h-3 w-3" />
        Transcript ready — edit below
      </div>
    );
  }

  return null;
}

function AssistantAvatar() {
  return (
    <div className="w-8 h-8 rounded-full bg-slate-900 dark:bg-slate-800 text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs border border-slate-700/60 tracking-wider select-none">
      V
    </div>
  );
}

function UserAvatar() {
  return (
    <div className="w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-900/60 border border-blue-200/60 dark:border-blue-800/40 shadow-2xs flex items-center justify-center shrink-0 text-blue-600 dark:text-blue-300">
      <User className="w-4 h-4" />
    </div>
  );
}

function renderInlineMarkdown(text: string): React.ReactNode {
  if (!text) return null;
  const regex = /(\*\*.*?\*\*|\*.*?\*|`.*?`|\[.*?\]\(.*?\))/g;
  const parts = text.split(regex);
  return parts.map((part, index) => {
    if (!part) return null;
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return <strong key={index} className="font-bold text-slate-950 dark:text-white">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length >= 2) {
      return <em key={index} className="italic text-slate-800 dark:text-slate-200">{part.slice(1, -1)}</em>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return <code key={index} className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-dark-bg3 text-xs font-mono text-blue-600 dark:text-blue-400 font-semibold">{part.slice(1, -1)}</code>;
    }
    const linkMatch = part.match(/^\[(.*?)\]\((.*?)\)$/);
    if (linkMatch) {
      return (
        <a key={index} href={linkMatch[2]} target="_blank" rel="noreferrer" className="text-blue-600 dark:text-blue-400 font-semibold underline hover:text-blue-700 inline-flex items-center gap-0.5">
          <span>{linkMatch[1]}</span>
          <ExternalLink className="w-3 h-3 inline ml-0.5" />
        </a>
      );
    }
    return part;
  });
}

function splitMarkdownTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isMarkdownTableStart(lines: string[], index: number): boolean {
  const current = lines[index]?.trim() || "";
  const next = lines[index + 1]?.trim() || "";
  return current.startsWith("|") && current.endsWith("|") && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(next);
}

function AssistantMarkdown({ content }: { content: string }) {
  if (!content) return null;

  const lines = content.trim().split(/\r?\n/);
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (!line) {
      i += 1;
      continue;
    }

    // 1. Code blocks (```lang ... ```)
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith("```")) i += 1;
      const codeContent = codeLines.join("\n");
      elements.push(
        <div key={`code-${i}`} className="my-3 rounded-xl border border-slate-200 dark:border-dark-border bg-slate-900 text-slate-100 overflow-hidden shadow-xs">
          {lang && (
            <div className="px-3.5 py-1.5 border-b border-slate-800 text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400 bg-slate-950/60">
              {lang}
            </div>
          )}
          <pre className="p-3.5 text-xs font-mono overflow-x-auto whitespace-pre leading-5">
            <code>{codeContent}</code>
          </pre>
        </div>
      );
      continue;
    }

    // 2. Markdown tables
    if (isMarkdownTableStart(lines, i)) {
      const header = splitMarkdownTableRow(lines[i]);
      const rows: string[][] = [];
      i += 2; // skip header and delimiter line
      while (i < lines.length && lines[i].trim().startsWith("|") && lines[i].includes("|")) {
        rows.push(splitMarkdownTableRow(lines[i]));
        i += 1;
      }
      elements.push(
        <div key={`table-${i}`} className="my-3 overflow-hidden rounded-xl border border-slate-200/90 dark:border-dark-border bg-white dark:bg-dark-bg2 shadow-xs">
          <div className="overflow-x-auto">
            <ColorableTable id="ViktorChatTab-2"><table className="w-full text-xs text-left border-collapse min-w-[500px]">
              <thead className="bg-slate-50 dark:bg-dark-bg3/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-dark-border font-bold">
                <tr>
                  {header.map((col, cIdx) => {
                    const isNum = /revenue|rate|cost|profit|spend|sold|qty|count|percent|%|\$|total/i.test(col);
                    return (
                      <th key={cIdx} className={`px-3.5 py-2.5 uppercase tracking-wider text-[10px] ${isNum ? "text-right" : "text-left"}`}>
                        {renderInlineMarkdown(col)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-dark-border/40">
                {rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-50/70 dark:hover:bg-dark-bg3/40 transition-colors">
                    {header.map((head, cIdx) => {
                      const isNum = /revenue|rate|cost|profit|spend|sold|qty|count|percent|%|\$|total/i.test(head);
                      const val = row[cIdx] || "";
                      return (
                        <td key={cIdx} className={`px-3.5 py-2.5 ${isNum ? "text-right font-mono font-medium" : "font-medium text-slate-800 dark:text-slate-200"}`}>
                          {renderInlineMarkdown(val)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>
        </div>
      );
      continue;
    }

    // 3. Headings (#, ##, ###, ####)
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const titleText = heading[2];
      const hClass =
        level === 1
          ? "text-base font-extrabold text-slate-950 dark:text-white mt-4 mb-2 pb-1.5 border-b border-slate-200/80 dark:border-dark-border tracking-tight"
          : level === 2
          ? "text-sm font-bold text-slate-900 dark:text-white mt-3.5 mb-1.5 tracking-tight"
          : "text-xs font-bold text-slate-900 dark:text-white mt-3 mb-1 uppercase tracking-wider text-slate-500";
      elements.push(
        <div key={`h-${i}`} className={hClass}>
          {renderInlineMarkdown(titleText)}
        </div>
      );
      i += 1;
      continue;
    }

    // 4. Numbered list items (1. , 2. )
    if (/^\d+\.\s+/.test(line)) {
      const numItems: { num: string; text: string }[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const m = lines[i].trim().match(/^(\d+)\.\s+(.+)$/);
        if (m) numItems.push({ num: m[1], text: m[2] });
        i += 1;
      }
      elements.push(
        <ol key={`ol-${i}`} className="my-2.5 space-y-2">
          {numItems.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2.5 text-xs sm:text-sm text-slate-800 dark:text-slate-200">
              <span className="mt-0.5 w-5 h-5 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center shrink-0 shadow-2xs">
                {item.num}
              </span>
              <div className="flex-1 min-w-0 leading-5 pt-0.5">
                {renderInlineMarkdown(item.text)}
              </div>
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // 5. Bullet lists (- or *)
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
        i += 1;
      }

      // Check if all items in this bullet list are key-value metrics (e.g. "Total Revenue: $1,200", "**Views**: 340")
      const kvPairs = items.map((it) => {
        const m = it.match(/^(\*\*.*?\*\*|[A-Za-z0-9\s/_-]+):\s*(.+)$/);
        return m ? { label: m[1].replace(/\*\*/g, "").trim(), value: m[2].trim() } : null;
      });
      const allKv = kvPairs.length >= 2 && kvPairs.every(Boolean) as boolean;

      if (allKv && kvPairs.length <= 8) {
        elements.push(
          <div key={`kv-grid-${i}`} className="my-3 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {kvPairs.map((kv, idx) => (
              <div key={idx} className="rounded-xl border border-slate-200/80 dark:border-dark-border bg-slate-50/70 dark:bg-dark-bg3/40 p-3 shadow-2xs">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-400 truncate">
                  {kv!.label}
                </div>
                <div className="mt-1 text-sm sm:text-base font-bold text-slate-900 dark:text-white font-mono tracking-tight">
                  {renderInlineMarkdown(kv!.value)}
                </div>
              </div>
            ))}
          </div>
        );
      } else {
        elements.push(
          <ul key={`ul-${i}`} className="my-2 space-y-1.5 pl-4 list-disc text-xs sm:text-sm text-slate-800 dark:text-slate-200">
            {items.map((item, idx) => (
              <li key={idx} className="pl-1 leading-5">
                {renderInlineMarkdown(item)}
              </li>
            ))}
          </ul>
        );
      }
      continue;
    }

    // 6. Blockquote (> ...)
    if (line.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s*/, ""));
        i += 1;
      }
      elements.push(
        <div key={`quote-${i}`} className="my-2.5 pl-3 py-1.5 border-l-2 border-blue-500 bg-blue-50/50 dark:bg-blue-950/20 text-xs sm:text-sm text-slate-700 dark:text-slate-300 rounded-r-lg">
          {renderInlineMarkdown(quoteLines.join(" "))}
        </div>
      );
      continue;
    }

    // 7. Regular paragraph
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !isMarkdownTableStart(lines, i)
    ) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    elements.push(
      <p key={`p-${i}`} className="text-xs sm:text-sm leading-6 text-slate-800 dark:text-slate-200">
        {renderInlineMarkdown(paragraph.join(" "))}
      </p>
    );
  }

  return <div className="space-y-2">{elements}</div>;
}


/** Deterministic pseudo-waveform from the attachment id. */
const WAVEFORM_BARS = 32;
const waveformHeights = (seed: number | string): number[] => {
  const key = String(seed);
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return Array.from({ length: WAVEFORM_BARS }, (_, index) => {
    const value = Math.sin(hash * 12.9898 + index * 78.233) * 43758.5453;
    const frac = value - Math.floor(value);
    return 0.25 + frac * 0.75;
  });
};


function AudioChip({ url, seed, duration, onRemove }: { url: string; seed: number | string; duration?: number; onRemove?: () => void }) {

  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(duration ?? 0);
  const bars = waveformHeights(seed);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTime = () => setCurrent(audio.currentTime);
    const onMeta = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) setTotal(audio.duration);
    };
    const onEnd = () => { setPlaying(false); setCurrent(0); };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onMeta);
    audio.addEventListener("ended", onEnd);
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onMeta);
      audio.removeEventListener("ended", onEnd);
    };
  }, []);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) { audio.pause(); setPlaying(false); }
    else { void audio.play(); setPlaying(true); }
  };

  const progress = total > 0 ? Math.min(1, current / total) : 0;

  return (
    <div className="inline-flex items-center gap-2.5 px-3 py-2 rounded-xl border border-slate-200/80 dark:border-dark-border bg-white dark:bg-dark-bg2 shadow-sm">
      <button
        type="button"
        title={playing ? "Pause" : "Play"}
        onClick={toggle}
        className="w-7 h-7 rounded-full bg-violet-600 hover:bg-violet-700 text-white flex items-center justify-center shrink-0 transition-colors"
      >
        {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
      </button>
      <div className="flex items-center gap-[2px] h-6">
        {bars.map((height, index) => {
          const active = index / WAVEFORM_BARS <= progress;
          return (
            <span
              key={index}
              className={`w-[3px] rounded-full transition-colors ${active ? "bg-violet-500" : playing ? "bg-slate-300 dark:bg-slate-600" : "bg-slate-200 dark:bg-slate-700"}`}
              style={{ height: `${Math.round(height * 22)}px` }}
            />
          );
        })}
      </div>
      <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-300 tabular-nums shrink-0">
        {fmtClock(Math.floor(current))} / {fmtClock(Math.ceil(total))}
      </span>
      {onRemove && (
        <button type="button" title="Remove" onClick={onRemove} className="w-5 h-5 rounded-full text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center justify-center shrink-0 transition-colors">
          <X className="w-3 h-3" />
        </button>
      )}
      <audio ref={audioRef} src={url} preload="metadata" className="hidden" />
    </div>
  );
}



export default function ViktorChatTab({ auth, onClose }: ViktorChatTabProps) {
  const canUseAi = Boolean(auth.user);
  const userInitial = String(auth.user?.name || auth.user?.email || "A").trim().charAt(0).toUpperCase() || "A";
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [input, setInput] = useState("");
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [responseStage, setResponseStage] = useState<ResponseStage | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [showSessionTelemetry, setShowSessionTelemetry] = useState(false);
  const [copiedId, setCopiedId] = useState<string | number | null>(null);
  const [feedback, setFeedback] = useState<Record<string | number, "like" | "dislike">>({});
  const sessionTelemetry = useMemo(() => buildSessionTelemetry(messages), [messages]);
  const mediaTranscribing = attachments.some((attachment) => (
    attachment.transcriptionStatus === "resolving"
    || attachment.transcriptionStatus === "uploading"
    || attachment.transcriptionStatus === "transcribing"
  ));
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const responseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordStartRef = useRef(0);
  const localUrlsRef = useRef<string[]>([]);
  const cancelledAttachmentIdsRef = useRef(new Set<number | string>());
  const transcriptionControllersRef = useRef(new Map<number | string, AbortController>());
  const transcriptionRequestIdsRef = useRef(new Map<number | string, string>());

  const handleCopy = async (id: string | number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {}
  };

  const handleFeedback = (id: string | number, type: "like" | "dislike") => {
    setFeedback((prev) => ({
      ...prev,
      [id]: prev[id] === type ? (undefined as any) : type,
    }));
  };

  const updateAttachment = (id: number | string, changes: Partial<ChatAttachment>) => {
    setAttachments((current) => current.map((attachment) => (
      attachment.id === id ? { ...attachment, ...changes } : attachment
    )));
  };

  const cancelTranscriptionRequest = (id: number | string) => {
    cancelledAttachmentIdsRef.current.add(id);
    transcriptionControllersRef.current.get(id)?.abort();
    transcriptionControllersRef.current.delete(id);
    transcriptionRequestIdsRef.current.delete(id);
  };

  const isCurrentTranscriptionRequest = (id: number | string, requestId: string) => (
    !cancelledAttachmentIdsRef.current.has(id)
    && transcriptionRequestIdsRef.current.get(id) === requestId
  );

  const releaseLocalUrl = (url: string) => {
    if (!url.startsWith("blob:")) return;
    URL.revokeObjectURL(url);
    localUrlsRef.current = localUrlsRef.current.filter((localUrl) => localUrl !== url);
  };

  const appendTranscriptToInput = (transcript: string) => {
    const cleanTranscript = transcript.trim();
    if (!cleanTranscript) return;
    setInput((current) => {
      if (!current.trim()) return cleanTranscript;
      if (current.includes(cleanTranscript)) return current;
      return `${current.trimEnd()}\n\n${cleanTranscript}`;
    });
    requestAnimationFrame(() => composerInputRef.current?.focus());
  };

  const uploadMediaForTranscription = async (attachment: ChatAttachment, sourceFile?: File) => {
    cancelledAttachmentIdsRef.current.delete(attachment.id);
    updateAttachment(attachment.id, { transcriptionStatus: "uploading", transcriptionError: undefined });
    const stageTimer = setTimeout(() => {
      updateAttachment(attachment.id, { transcriptionStatus: "transcribing" });
    }, 500);

    try {
      let file = sourceFile;
      if (!file) {
        const sourceResponse = await fetch(attachment.url);
        if (!sourceResponse.ok) throw new Error("The saved recording could not be loaded for retry.");
        const blob = await sourceResponse.blob();
        file = new File([blob], attachment.name, { type: blob.type || attachment.mime || "application/octet-stream" });
      }
      file = prepareFileForUpload(file, attachment.kind);

      const result = await api.aiAssistant.uploadAttachment(file);
      clearTimeout(stageTimer);
      if (cancelledAttachmentIdsRef.current.has(attachment.id)) return;

      const transcript = extractSpokenTranscript(result.extracted_text);
      const nextUrl = result.url || attachment.url;
      if (nextUrl !== attachment.url) releaseLocalUrl(attachment.url);

      updateAttachment(attachment.id, {
        id: result.id || attachment.id,
        url: nextUrl,
        mime: result.mime || attachment.mime,
        extracted_text: result.extracted_text,
        note: result.note,
        byte_size: result.byte_size,
        isLocal: false,
        transcriptionStatus: transcript ? "ready" : "error",
        transcriptionError: transcript ? undefined : transcriptionErrorFromNote(result.note),
        transcriptDraft: transcript || undefined,
      });

      if (transcript) appendTranscriptToInput(transcript);
    } catch (error) {
      clearTimeout(stageTimer);
      if (cancelledAttachmentIdsRef.current.has(attachment.id)) return;
      updateAttachment(attachment.id, {
        transcriptionStatus: "error",
        transcriptionError: error instanceof Error ? error.message : "Could not transcribe this media.",
      });
    }
  };

  const transcribeSharedVideoLink = async (attachment: ChatAttachment) => {
    cancelTranscriptionRequest(attachment.id);
    cancelledAttachmentIdsRef.current.delete(attachment.id);
    const controller = new AbortController();
    const requestId = createTranscriptRequestId();
    transcriptionControllersRef.current.set(attachment.id, controller);
    transcriptionRequestIdsRef.current.set(attachment.id, requestId);

    const previousTranscript = attachment.transcriptDraft || extractSpokenTranscript(attachment.extracted_text);
    if (previousTranscript) {
      setInput((current) => removeTranscriptFromComposer(current, previousTranscript));
    }
    updateAttachment(attachment.id, {
      extracted_text: undefined,
      note: undefined,
      transcriptionStatus: "resolving",
      transcriptionError: undefined,
      transcriptionRequestId: requestId,
      transcriptDraft: undefined,
    });
    const stageTimer = setTimeout(() => {
      if (isCurrentTranscriptionRequest(attachment.id, requestId)) {
        updateAttachment(attachment.id, { transcriptionStatus: "transcribing" });
      }
    }, 1200);

    try {
      const result = await api.aiAssistant.transcribeLink(attachment.url, {
        signal: controller.signal,
        requestId,
      });
      if (
        !isCurrentTranscriptionRequest(attachment.id, requestId)
        || (result.request_id && result.request_id !== requestId)
      ) return;

      const transcript = (result.transcript || extractSpokenTranscript(result.extracted_text)).trim();
      updateAttachment(attachment.id, {
        name: result.title || result.filename || attachment.name,
        mime: "text/uri-list",
        extracted_text: result.extracted_text,
        note: result.note,
        transcriptionStatus: transcript ? "ready" : "error",
        transcriptionError: transcript
          ? undefined
          : result.note || "The shared video transcript is unavailable. Upload the WebM/MP4 file instead.",
        transcriptionRequestId: undefined,
        transcriptDraft: transcript || undefined,
      });

      if (transcript) appendTranscriptToInput(transcript);
    } catch (error) {
      if (controller.signal.aborted || !isCurrentTranscriptionRequest(attachment.id, requestId)) return;
      updateAttachment(attachment.id, {
        transcriptionStatus: "error",
        transcriptionError: error instanceof Error
          ? error.message
          : "The shared video could not be processed. Upload the WebM/MP4 file instead.",
        transcriptionRequestId: undefined,
      });
    } finally {
      clearTimeout(stageTimer);
      if (transcriptionRequestIdsRef.current.get(attachment.id) === requestId) {
        transcriptionControllersRef.current.delete(attachment.id);
        transcriptionRequestIdsRef.current.delete(attachment.id);
      }
    }
  };

  const uploadMediaInOrder = async (items: Array<{ attachment: ChatAttachment; file: File }>) => {
    for (const item of items) await uploadMediaForTranscription(item.attachment, item.file);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, attachments, recording, sending, responseStage]);

  useEffect(() => {
    const textarea = composerInputRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
  }, [input]);

  // Revoke locally created object URLs when the popup closes.
  useEffect(() => {
    return () => {
      transcriptionControllersRef.current.forEach((controller) => controller.abort());
      transcriptionControllersRef.current.clear();
      transcriptionRequestIdsRef.current.clear();
      localUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      if (responseTimerRef.current) clearTimeout(responseTimerRef.current);
      stopRecordingTracks();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Sessions ──────────────────────────────────────────────
  const loadConversations = async () => {
    if (!canUseAi) return;
    setConversationsLoading(true);
    try {
      const result = await api.aiAssistant.listConversations();
      setConversations((result.conversations || []) as ConversationSummary[]);
    } catch {
      /* history is non-critical; keep whatever we have */
    } finally {
      setConversationsLoading(false);
    }
  };

  useEffect(() => {
    if (canUseAi) void loadConversations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUseAi]);

  const openConversation = async (conversationId: number) => {
    setSendError(null);
    setMessagesLoading(true);
    setActiveConversationId(conversationId);
    try {
      const result = await api.aiAssistant.getConversation(conversationId);
      const dbMessages = (result.messages || []) as any[];
      setMessages(dbMessages.map(messageFromDb));
    } catch (error: any) {
      setSendError(error?.message || "Could not load this conversation.");
      setMessages([]);
    } finally {
      setMessagesLoading(false);
    }
  };

  const startNewConversation = () => {
    attachments.forEach((attachment) => {
      cancelTranscriptionRequest(attachment.id);
      if (attachment.isLocal) releaseLocalUrl(attachment.url);
    });
    setActiveConversationId(null);
    setMessages([]);
    setAttachments([]);
    setInput("");
    setSendError(null);
    setShowSessionTelemetry(false);
  };

  const archiveConversation = async (conversationId: number) => {
    try {
      await api.aiAssistant.archiveConversation(conversationId);
      if (activeConversationId === conversationId) startNewConversation();
      void loadConversations();
    } catch (error: any) {
      setSendError(error?.message || "Could not delete this conversation.");
    }
  };


  const stopRecordingTracks = () => {
    if (recordTimerRef.current) { clearInterval(recordTimerRef.current); recordTimerRef.current = null; }
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    mediaRecorderRef.current = null;
  };

  const startRecording = async () => {
    setMicError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setMicError("Audio recording is not supported in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recordChunksRef.current = [];
      recorder.ondataavailable = (event) => { if (event.data.size > 0) recordChunksRef.current.push(event.data); };
      recorder.onstop = () => {
        const seconds = Math.max(1, Math.round((Date.now() - recordStartRef.current) / 1000));
        const blob = new Blob(recordChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (blob.size > 0) {
          const name = `Recording ${fmtClock(seconds)}.webm`;
          const url = URL.createObjectURL(blob);
          localUrlsRef.current.push(url);
          const uploadMime = canonicalUploadMime(blob.type, "audio", name);
          const file = new File([blob], name, { type: uploadMime });
          const attachment: ChatAttachment = {
            id: nextId++,
            kind: "audio",
            name,
            url,
            isLocal: true,
            duration: seconds,
            mime: uploadMime,
            byte_size: file.size,
            transcriptionStatus: "uploading",
          };
          addAttachments([attachment]);
          void uploadMediaForTranscription(attachment, file);
        }
        stopRecordingTracks();
      };
      mediaRecorderRef.current = recorder;
      recordStartRef.current = Date.now();
      setRecordSeconds(0);
      recorder.start();
      setRecording(true);
      recordTimerRef.current = setInterval(() => {
        setRecordSeconds(Math.round((Date.now() - recordStartRef.current) / 1000));
      }, 250);
    } catch (error: any) {
      stopRecordingTracks();
      setMicError(error?.name === "NotAllowedError" ? "Microphone access was denied. Allow it in your browser to record." : "Unable to access the microphone.");
    }
  };

  const stopRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    else { stopRecordingTracks(); setRecording(false); }
    setRecording(false);
  };

  const toggleRecording = () => { recording ? stopRecording() : void startRecording(); };

  const cancelRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder) recorder.onstop = null;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    recordChunksRef.current = [];
    stopRecordingTracks();
    setRecording(false);
  };



  const addAttachments = (items: ChatAttachment[]) => {
    if (items.length) setAttachments((current) => [...current, ...items]);
  };

  const handlePickFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const sources = Array.from(files);
    const items: ChatAttachment[] = sources.map((file) => {
      const kind = detectFileKind(file.type || file.name);
      const url = URL.createObjectURL(file);
      localUrlsRef.current.push(url);
      return {
        id: nextId++,
        kind,
        name: file.name,
        url,
        isLocal: true,
        mime: file.type,
        byte_size: file.size,
        transcriptionStatus: kind === "audio" || kind === "video" ? "uploading" : undefined,
      };
    });
    addAttachments(items);
    void uploadMediaInOrder(items.flatMap((attachment, index) => (
      attachment.kind === "audio" || attachment.kind === "video"
        ? [{ attachment, file: sources[index] }]
        : []
    )));
  };

  const handleInputPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    // 1. Screenshots / copied files come through as clipboard files.
    const pastedFiles = Array.from(event.clipboardData.files || []);
    if (pastedFiles.length > 0) {
      event.preventDefault();
      const items = pastedFiles.map((file): ChatAttachment => {
        const kind = detectFileKind(file.type || file.name);
        const url = URL.createObjectURL(file);
        localUrlsRef.current.push(url);
        return {
          id: nextId++,
          kind,
          name: file.name || `Pasted ${nowTime()}`,
          url,
          isLocal: true,
          mime: file.type,
          byte_size: file.size,
          transcriptionStatus: kind === "audio" || kind === "video" ? "uploading" : undefined,
        };
      });
      addAttachments(items);
      void uploadMediaInOrder(items.flatMap((attachment, index) => (
        attachment.kind === "audio" || attachment.kind === "video"
          ? [{ attachment, file: pastedFiles[index] }]
          : []
      )));
      return;
    }
    // 2. Supported shared-video URLs resolve and transcribe immediately.
    // Other URLs stay in the textarea so the normal backend link reader handles them.
    const pasted = event.clipboardData.getData("text").trim();
    if (!pasted || !URL_RE.test(pasted)) return;
    const provider = supportedVideoLinkProvider(pasted);
    if (!provider) return;
    event.preventDefault();
    const attachment: ChatAttachment = {
      id: nextId++,
      kind: "link",
      name: provider === "loom" ? "Loom video" : "AwesomeScreenshot video",
      url: pasted,
      isLocal: false,
      mime: "text/uri-list",
      transcriptionStatus: "resolving",
    };
    const pastedIdentity = sharedVideoLinkIdentity(pasted);
    const previousCopies = attachments.filter((item) => (
      item.kind === "link" && sharedVideoLinkIdentity(item.url) === pastedIdentity
    ));
    if (previousCopies.length) {
      previousCopies.forEach((item) => cancelTranscriptionRequest(item.id));
      setInput((current) => previousCopies.reduce(
        (next, item) => removeTranscriptFromComposer(
          next,
          item.transcriptDraft || extractSpokenTranscript(item.extracted_text),
        ),
        current,
      ));
      const previousIds = new Set(previousCopies.map((item) => item.id));
      setAttachments((current) => [
        ...current.filter((item) => !previousIds.has(item.id)),
        attachment,
      ]);
    } else {
      addAttachments([attachment]);
    }
    void transcribeSharedVideoLink(attachment);
  };


  const removeAttachment = (id: number | string) => {
    cancelTranscriptionRequest(id);
    const target = attachments.find((attachment) => attachment.id === id);
    const transcript = target?.transcriptDraft || extractSpokenTranscript(target?.extracted_text);
    if (transcript) {
      setInput((current) => removeTranscriptFromComposer(current, transcript));
    }
    setAttachments((current) => {
      if (target?.isLocal) releaseLocalUrl(target.url);
      return current.filter((a) => a.id !== id);
    });
  };

  const handleComposerInputChange = (value: string) => {
    const transcriptOwners = attachments.filter((attachment) => Boolean(attachment.transcriptDraft));
    if (transcriptOwners.length === 1 && input === transcriptOwners[0].transcriptDraft) {
      updateAttachment(transcriptOwners[0].id, { transcriptDraft: value });
    }
    setInput(value);
    if (value.trim()) return;

    const transcriptAttachmentIds = new Set(
      attachments
        .filter((attachment) => (
          Boolean(attachment.transcriptionStatus)
          && (attachment.kind === "link" || attachment.kind === "audio" || attachment.kind === "video")
        ))
        .map((attachment) => attachment.id),
    );
    if (!transcriptAttachmentIds.size) return;

    attachments.forEach((attachment) => {
      if (!transcriptAttachmentIds.has(attachment.id)) return;
      cancelTranscriptionRequest(attachment.id);
      if (attachment.isLocal) releaseLocalUrl(attachment.url);
    });
    setAttachments((current) => current.filter((attachment) => !transcriptAttachmentIds.has(attachment.id)));
  };

  const handleSend = async () => {
    const text = input.trim();
    if ((!text && attachments.length === 0) || sending || mediaTranscribing) return;
    if (!canUseAi) {
      setSendError("Sign in to use the AI Assistant.");
      return;
    }
    setSending(true);
    setResponseStage("sending");
    setSendError(null);
    let optimisticId: string | null = null;

    try {
      const uploaded = await Promise.all(attachments.map(async (attachment) => {
        if (!attachment.isLocal || attachment.kind === "link") return attachment;
        const sourceResponse = await fetch(attachment.url);
        if (!sourceResponse.ok) throw new Error(`Could not read ${attachment.name} for upload.`);
        const blob = await sourceResponse.blob();
        const sourceFile = new File([blob], attachment.name, { type: blob.type || attachment.mime || "application/octet-stream" });
        const file = prepareFileForUpload(sourceFile, attachment.kind);
        const result = await api.aiAssistant.uploadAttachment(file);
        releaseLocalUrl(attachment.url);
        return {
          ...attachment,
          id: result.id || attachment.id,
          url: result.url || attachment.url,
          mime: result.mime || attachment.mime,
          extracted_text: result.extracted_text,
          note: result.note,
          byte_size: result.byte_size,
          isLocal: false,
        } as ChatAttachment;
      }));

      // If user provided no typed text, check if an audio/video recording was transcribed
      const spokenTranscript = uploaded
        .filter((attachment) => attachment.kind === "audio" || attachment.kind === "video")
        .map((attachment) => extractSpokenTranscript(attachment.extracted_text))
        .find(Boolean);
      const effectiveText = text || spokenTranscript || "";

      optimisticId = `local-${Date.now()}`;
      const userMessage: ChatMessage = {
        id: optimisticId,
        role: "user",
        content: effectiveText,
        time: nowTime(),
        attachments: uploaded,
      };
      setMessages((current) => [...current, userMessage]);
      setAttachments([]);
      setInput("");
      setResponseStage("analyzing");
      responseTimerRef.current = setTimeout(() => setResponseStage("waiting"), 8000);

      const history = messages
        .filter((m) => !m.failed)
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.content }));

      const response = await api.aiAssistant.message({
        message: effectiveText || "(see attachments)",
        conversation_id: activeConversationId,
        history,
        attachments: uploaded.map(attachmentPayload),
      });

      const assistantMessage: ChatMessage = response.messages?.assistant
        ? messageFromDb(response.messages.assistant)
        : {
            id: `reply-${Date.now()}`,
            role: "assistant",
            content: String(response.answer || ""),
            time: nowTime(),
            attachments: [],
          };
      const savedUser = response.messages?.user ? messageFromDb(response.messages.user) : null;
      setMessages((current) => {
        const withoutOptimistic = current.filter((m) => m.id !== optimisticId);
        const base = savedUser ? [...withoutOptimistic, savedUser] : withoutOptimistic;
        return [...base, assistantMessage];
      });
      if (response.conversation_id) {
        setActiveConversationId(response.conversation_id);
      }
      void loadConversations();
    } catch (error: any) {
      setSendError(error?.message || "Message failed. Please try again.");
      if (optimisticId) {
        setMessages((current) => current.map((message) => (
          message.id === optimisticId ? { ...message, failed: true } : message
        )));
      }
    } finally {
      if (responseTimerRef.current) {
        clearTimeout(responseTimerRef.current);
        responseTimerRef.current = null;
      }
      setResponseStage(null);
      setSending(false);
    }
  };




  if (!canUseAi) {
    return (
      <div className="h-full min-h-0 flex flex-col items-center justify-center text-center px-6">
        <div className="w-12 h-12 rounded-full bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border shadow-sm flex items-center justify-center">
          <MessageSquare className="w-6 h-6 text-blue-500" />
        </div>
        <p className="mt-3 text-sm font-bold text-slate-700 dark:text-slate-200">Sign in required</p>
        <p className="mt-1 max-w-sm text-xs leading-5 text-slate-400">Sign in to use the AI Assistant.</p>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-slate-50/60 dark:bg-dark-bg3/20 md:flex-row">
      {/* Sessions sidebar */}
      <aside className="flex h-44 w-full shrink-0 flex-col border-b border-slate-200 bg-slate-50 dark:border-dark-border dark:bg-dark-bg3/40 sm:h-52 md:h-auto md:w-60 md:border-b-0 md:border-r xl:w-72">
        <div className="p-2.5">
          <button
            type="button"
            onClick={startNewConversation}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 shadow-sm transition-colors hover:bg-slate-50 dark:border-dark-border dark:bg-dark-bg2 dark:text-slate-200 dark:hover:bg-dark-bg3"
          >
            <Plus className="w-4 h-4" />
            New conversation
          </button>
        </div>
        <div className="flex items-center justify-between px-3 pb-1.5 pt-0.5">
          <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400">History</span>
          <button
            type="button"
            title="Download all conversations"
            onClick={() => api.aiAssistant.downloadAllConversations("json")}
            className="w-7 h-7 rounded-lg border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg2 text-slate-500 hover:text-indigo-600 hover:border-indigo-200 flex items-center justify-center transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2.5"><PageLoadingBoundary compact className="[&>.tdo-loading-content]:gap-1" loading={!!(conversationsLoading && conversations.length === 0)} skeleton={<BodySkeleton name="Viktor Chat" kind="list" rows={4} />}>{<>
          
          {!conversationsLoading && conversations.length === 0 && (
            <div className="px-3 py-6 text-center text-xs text-slate-400">No conversations yet.</div>
          )}
          {conversations.map((conversation) => {
            const active = activeConversationId === conversation.id;
            return (
              <div
                key={conversation.id}
                role="button"
                tabIndex={0}
                onClick={() => void openConversation(conversation.id)}
                className={`group relative cursor-pointer rounded-lg px-2.5 py-2 transition-colors ${active ? "bg-indigo-100/80 dark:bg-indigo-950/40" : "hover:bg-slate-100 dark:hover:bg-dark-bg3"}`}
              >
                <div className={`truncate pr-5 text-xs font-bold ${active ? "text-indigo-700 dark:text-indigo-300" : "text-slate-700 dark:text-slate-200"}`}>{conversation.title || "Untitled"}</div>
                {conversation.summary && <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">{conversation.summary}</div>}
                <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-400">
                  <Clock className="w-3 h-3" />
                  {formatSessionTime(conversation.updated_at)}
                </div>
                <button
                  type="button"
                  title="Delete conversation"
                  onClick={(event) => { event.stopPropagation(); void archiveConversation(conversation.id); }}
                  className="absolute top-2 right-2 w-7 h-7 rounded-lg text-slate-300 hover:text-rose-600 hover:bg-white dark:hover:bg-dark-bg2 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </>}</PageLoadingBoundary></div>
        <div className="border-t border-slate-200 p-2.5 dark:border-dark-border">
          <button
            type="button"
            disabled={!activeConversationId}
            onClick={() => setShowSessionTelemetry(true)}
            title={activeConversationId ? "View usage and performance for this session" : "Select a conversation first"}
            className="inline-flex w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-slate-700 shadow-sm transition-colors hover:border-indigo-300 hover:text-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 dark:border-dark-border dark:bg-dark-bg2 dark:text-slate-300 dark:hover:border-indigo-800 dark:hover:text-indigo-300"
          >
            <Activity className="h-4 w-4 text-indigo-600 dark:text-indigo-300" />
            <span>Usage</span>
            <span className="ml-auto rounded-md bg-indigo-50 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">Calls</span>
          </button>
        </div>
      </aside>

      {/* Chat column */}
      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        {/* Chat header — conversation title + status */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-3 py-2 dark:border-dark-border dark:bg-dark-bg2 sm:px-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 dark:bg-indigo-950/40">
              <MessageSquare className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-sm font-extrabold leading-4 text-slate-900 dark:text-white">
                {conversations.find((conversation) => conversation.id === activeConversationId)?.title || "New conversation"}
              </h3>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Online
              </div>
            </div>
          </div>
          {onClose && (
            <button
              type="button"
              title="Close chat"
              onClick={onClose}
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 transition-colors hover:bg-slate-50 hover:text-slate-700 dark:border-dark-border dark:bg-dark-bg2 dark:hover:bg-dark-bg3 dark:hover:text-slate-200"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Conversation area */}
        <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-4 sm:px-5"><PageLoadingBoundary compact className="[&>.tdo-loading-content]:gap-4" loading={!!(messagesLoading)} skeleton={<BodySkeleton name="Viktor Chat" kind="paragraph" rows={5} />}>{<>
        
        {!messagesLoading && messages.length === 0 && (
          <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-center">
            <div className="w-12 h-12 rounded-full bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border shadow-sm flex items-center justify-center">
              <MessageSquare className="w-6 h-6 text-blue-500" />
            </div>
            <p className="mt-3 text-sm font-bold text-slate-700 dark:text-slate-200">Start the conversation</p>
            <p className="mt-1 text-xs text-slate-400">Ask anything about this workflow.</p>
          </div>
        )}
        {messages.map((message) =>
          message.role === "user" ? (
            <div key={message.id} className="mx-auto flex w-full max-w-5xl items-start justify-end gap-2.5">
              <div className="flex max-w-[84%] flex-col items-end sm:max-w-2xl">
                <span className="mb-1 px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">You</span>
                <div className="max-w-full rounded-2xl rounded-tr-md border border-blue-200/80 bg-gradient-to-br from-blue-50 to-indigo-50 px-4 py-3 text-slate-800 shadow-sm dark:border-blue-900/60 dark:from-blue-950/60 dark:to-indigo-950/40 dark:text-slate-100">
                  {message.attachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap justify-end gap-2">
                      {message.attachments.map((attachment) => {
                        if (attachment.kind === "image") {
                          return (
                            <a key={attachment.id} href={attachment.url} target="_blank" rel="noreferrer" className="block w-24 h-24 rounded-xl overflow-hidden border border-slate-200 bg-white hover:opacity-90 transition-opacity shadow-xs">
                              <img src={attachment.url} alt={attachment.name} className="w-full h-full object-cover" />
                            </a>
                          );
                        }
                        if (attachment.kind === "video") {
                          return (
                            <div key={attachment.id} className="w-44 rounded-xl overflow-hidden border border-slate-200 bg-black">
                              <video src={attachment.url} controls className="w-full aspect-video bg-black" />
                              <div className="px-2 py-1 text-[10px] font-semibold text-white truncate bg-black/60">{attachment.name}</div>
                            </div>
                          );
                        }
                        if (attachment.kind === "audio") {
                          return <AudioChip key={attachment.id} url={attachment.url} seed={attachment.id} duration={attachment.duration} />;
                        }
                        return (
                          <a key={attachment.id} href={attachment.url} target="_blank" rel="noreferrer" className="max-w-[260px] px-2.5 py-1.5 rounded-xl bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border inline-flex items-center gap-2 hover:bg-slate-50 dark:hover:bg-dark-bg3 transition-colors text-slate-700 dark:text-slate-200 shadow-2xs">
                            <AttachmentIcon kind={attachment.kind} className="w-4 h-4 shrink-0" />
                            <span className="text-xs font-semibold truncate">{attachment.name}</span>
                            <ExternalLink className="w-3 h-3 text-slate-400 shrink-0 ml-auto" />
                          </a>
                        );
                      })}
                    </div>
                  )}
                  {message.content && <p className="break-words whitespace-pre-wrap text-sm font-normal leading-6">{userFacingMessageContent(message.content)}</p>}
                </div>
                <div className="mt-1.5 flex items-center gap-1 px-1 text-[10px] font-medium text-slate-400">
                  <span>{message.time}</span>
                  <CheckCheck className="w-3.5 h-3.5 text-blue-500" />
                </div>
              </div>
              <UserAvatar />
            </div>
          ) : (
            <div key={message.id} className="mx-auto flex w-full max-w-5xl items-start gap-2.5">
              <AssistantAvatar />
              <div className="flex min-w-0 max-w-[90%] flex-col items-start sm:max-w-3xl">
                <span className="mb-1 px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">Viktor</span>
                <div className="w-full space-y-3 rounded-2xl rounded-tl-md border border-slate-200/90 bg-white p-4 shadow-sm ring-1 ring-slate-950/[0.02] dark:border-dark-border dark:bg-dark-bg2 dark:ring-white/[0.03] sm:p-5">
                  <AssistantMarkdown content={message.content} />
                  {message.steps && (
                    <ol className="space-y-2.5 pt-2">
                      {message.steps.map((step, index) => (
                        <li key={step.title} className="flex items-start gap-2.5">
                          <span className="mt-0.5 w-5 h-5 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center shrink-0">{index + 1}</span>
                          <div>
                            <div className="text-xs font-bold text-slate-900 dark:text-white">{step.title}</div>
                            <div className="text-xs text-slate-500 dark:text-slate-400 leading-5">{step.description}</div>
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                  {message.outro && <p className="text-sm leading-6 text-slate-800 dark:text-slate-200">{message.outro}</p>}
                </div>

                {/* Bottom Action Bar */}
                <div className="mt-1.5 flex w-full items-center justify-between px-1 text-slate-400">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      title="Copy response"
                      onClick={() => void handleCopy(message.id, message.content)}
                      className="w-7 h-7 rounded-lg hover:bg-slate-100 dark:hover:bg-dark-bg3 hover:text-slate-700 dark:hover:text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
                    >
                      {copiedId === message.id ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      title="Good response"
                      onClick={() => handleFeedback(message.id, "like")}
                      className={`w-7 h-7 rounded-lg hover:bg-slate-100 dark:hover:bg-dark-bg3 flex items-center justify-center transition-colors cursor-pointer ${
                        feedback[message.id] === "like" ? "text-blue-600 bg-blue-50 dark:bg-blue-950/30" : "hover:text-slate-700 dark:hover:text-slate-200"
                      }`}
                    >
                      <ThumbsUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Bad response"
                      onClick={() => handleFeedback(message.id, "dislike")}
                      className={`w-7 h-7 rounded-lg hover:bg-slate-100 dark:hover:bg-dark-bg3 flex items-center justify-center transition-colors cursor-pointer ${
                        feedback[message.id] === "dislike" ? "text-rose-600 bg-rose-50 dark:bg-rose-950/30" : "hover:text-slate-700 dark:hover:text-slate-200"
                      }`}
                    >
                      <ThumbsDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="More options"
                      className="w-7 h-7 rounded-lg hover:bg-slate-100 dark:hover:bg-dark-bg3 hover:text-slate-700 dark:hover:text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <span className="text-[11px] font-medium text-slate-400 tabular-nums">{message.time}</span>
                </div>
              </div>
            </div>
          )
        )}
        {sending && responseStage && (
          <div role="status" aria-live="polite" className="mx-auto flex w-full max-w-5xl items-start gap-2.5">
            <AssistantAvatar />
            <div className="flex min-w-0 max-w-[90%] flex-col items-start sm:max-w-3xl">
              <span className="mb-1 px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">Viktor</span>
              <div className="flex items-center gap-3 rounded-2xl rounded-tl-md border border-indigo-200/80 bg-white px-4 py-3 shadow-sm dark:border-indigo-900/60 dark:bg-dark-bg2 sm:min-w-80">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300">
                  <Clock className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{RESPONSE_STAGE_COPY[responseStage].title}</p>
                  <p className="mt-0.5 text-xs leading-5 text-slate-500 dark:text-slate-400">{RESPONSE_STAGE_COPY[responseStage].detail}</p>
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-1" aria-hidden="true">
                  {[0, 1, 2].map((dot) => (
                    <span
                      key={dot}
                      className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400"
                      style={{ animationDelay: `${dot * 140}ms` }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </>}</PageLoadingBoundary></div>

      {/* Composer */}
      <div className="shrink-0 border-t border-slate-100 bg-white px-3 pb-2.5 pt-2 dark:border-dark-border/60 dark:bg-dark-bg2 sm:px-5">
        <div className="max-w-3xl mx-auto">
        {micError && (
          <div className="mb-2 px-3 py-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-xs font-semibold text-rose-600 dark:text-rose-300 flex items-start justify-between gap-2">
            <span>{micError}</span>
            <button type="button" onClick={() => setMicError(null)} className="shrink-0 hover:text-rose-800"><X className="w-3.5 h-3.5" /></button>
          </div>
        )}
        {sendError && (
          <div className="mb-2 px-3 py-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-start justify-between gap-2">
            <span>{sendError}</span>
            <button type="button" onClick={() => setSendError(null)} className="shrink-0 hover:text-amber-900"><X className="w-3.5 h-3.5" /></button>
          </div>
        )}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {attachments.map((attachment) => (
              attachment.kind === "audio" ? (
                <div key={attachment.id} className="flex max-w-full flex-col">
                  <AudioChip url={attachment.url} seed={attachment.id} duration={attachment.duration} onRemove={() => removeAttachment(attachment.id)} />
                  <MediaTranscriptionStatus attachment={attachment} onRetry={() => void uploadMediaForTranscription(attachment)} />
                </div>
              ) : (
                <div key={attachment.id} className="group relative max-w-[260px] px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg2 shadow-xs inline-flex items-center gap-2">
                  <AttachmentIcon kind={attachment.kind} className="w-4 h-4 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">{attachment.name}</div>
                    {attachment.byte_size ? <div className="text-[10px] text-slate-400">{(attachment.byte_size / 1024).toFixed(0)} KB</div> : null}
                    <MediaTranscriptionStatus
                      attachment={attachment}
                      onRetry={() => void (
                        attachment.kind === "link"
                          ? transcribeSharedVideoLink(attachment)
                          : uploadMediaForTranscription(attachment)
                      )}
                    />
                  </div>
                  <button type="button" title="Remove" onClick={() => removeAttachment(attachment.id)} className="w-5 h-5 rounded-full text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center justify-center shrink-0 transition-colors">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )
            ))}
          </div>
        )}
        {recording && (
          <div className="mb-2 inline-flex items-center gap-2.5 px-3 py-1.5 rounded-full border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 shadow-sm">
            <Mic className="w-3.5 h-3.5 text-rose-600" />
            <span className="text-xs font-bold text-rose-600 dark:text-rose-300">Recording…</span>
            <span className="text-xs font-semibold text-slate-500 tabular-nums">{fmtClock(recordSeconds)}</span>
            <button type="button" title="Stop recording" onClick={stopRecording} className="w-6 h-6 rounded-full bg-rose-600 hover:bg-rose-700 text-white flex items-center justify-center transition-colors">
              <span className="w-2 h-2 rounded-[2px] bg-white animate-pulse" />
            </button>
            <button type="button" title="Cancel recording" onClick={cancelRecording} className="w-6 h-6 rounded-full text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center justify-center transition-colors">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
          <button type="button" title="Attach files (PDF, DOCX, XLSX, CSV, ZIP, Media, Audio)" onClick={() => fileInputRef.current?.click()} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-200 text-slate-500 transition-colors hover:bg-slate-50 dark:border-dark-border dark:text-slate-300 dark:hover:bg-dark-bg3">
            <span className="text-lg leading-none">+</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.md,.json,.zip,.tar,.gz,image/*,video/*,audio/*"
            multiple
            className="hidden"
            onChange={(event) => { handlePickFiles(event.target.files); event.currentTarget.value = ""; }}
          />
          <textarea
            ref={composerInputRef}
            rows={1}
            value={input}
            onChange={(event) => handleComposerInputChange(event.target.value)}
            onPaste={handleInputPaste}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); handleSend(); } }}
            placeholder={recording ? "Recording… click the red button to stop" : mediaTranscribing ? "Transcribing media… the editable transcript will appear here" : sending ? "Viktor is preparing a response…" : "Ask anything, attach PDF/ZIP/media, or paste any Web/Loom link..."}
            aria-label="Message Viktor"
            className="max-h-40 min-h-8 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1.5 text-sm leading-5 text-slate-800 outline-none placeholder:text-slate-400 dark:text-slate-100"
          />
          <div className="flex items-center gap-0.5 shrink-0 text-slate-400">
            <button type="button" title={recording ? "Stop recording" : "Record audio"} onClick={toggleRecording} className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${recording ? "animate-pulse bg-rose-600 text-white shadow-md shadow-rose-500/30 hover:bg-rose-700" : "hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-dark-bg3 dark:hover:text-slate-300"}`}>
              {recording ? <span className="w-2.5 h-2.5 rounded-[2px] bg-white" /> : <Mic className="w-4 h-4" />}
            </button>
            <button
              type="button"
              title={mediaTranscribing ? "Waiting for media transcription" : sending ? "Sending…" : "Send"}
              onClick={() => void handleSend()}
              disabled={sending || mediaTranscribing || (!input.trim() && attachments.length === 0)}
              className="w-8 h-8 rounded-full bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white flex items-center justify-center transition-all shadow-sm shadow-blue-500/25 shrink-0 cursor-pointer"
             aria-busy={sending || mediaTranscribing}>
              {<ArrowUp className="w-4 h-4 stroke-[2.5]" />}
            </button>
          </div>
        </div>
        <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span>
            {mediaTranscribing
              ? "Creating an editable transcript…"
              : responseStage
                ? RESPONSE_STAGE_COPY[responseStage].title
                : "Connected to dashboard data via Viktor."}
          </span>
        </div>
        </div>
      </div>
      </div>
      {showSessionTelemetry && activeConversationId && (
        <SessionTelemetryDialog
          title={conversations.find((conversation) => conversation.id === activeConversationId)?.title || "Conversation"}
          turns={sessionTelemetry}
          onClose={() => setShowSessionTelemetry(false)}
        />
      )}
    </div>
  );
}

