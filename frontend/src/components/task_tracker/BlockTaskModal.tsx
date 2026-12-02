import { Clock } from "lucide-react";
/**
 * Blocked / Stuck report form (doc §3).
 *
 * The form mirrors what the server demands — reason, a real description, at
 * least one proof and an escalation owner — but it never *is* the check. The
 * submit button stays enabled and the backend's refusal is rendered verbatim,
 * because §21 is explicit that a disabled UI control is not authorisation.
 * Mirroring the rules here just saves a round trip; the round trip still
 * happens.
 */
import { useEffect, useState } from "react";
import { AlertCircle, Link2, Paperclip, Trash2, Upload, X } from "lucide-react";
import type { DirectoryUser, EvidenceKind, Task } from "../../store/taskTrackerApi";
import { EVIDENCE_LABEL, TaskApiError, UPLOADABLE_KINDS, taskApi } from "../../store/taskTrackerApi";

const MIN_DESCRIPTION = 20;

const FIELD =
  "w-full bg-dark-bg3 border border-dark-border rounded px-2 py-1.5 text-[11px] text-dark-text " +
  "placeholder-dark-text3 outline-none focus:border-dark-accent";

const LINK_HINT: Record<EvidenceKind, string> = {
  screenshot: "https://drive.google.com/file/d/…",
  video: "https://www.loom.com/share/…",
  document: "https://docs.google.com/document/d/…",
  sheet: "https://docs.google.com/spreadsheets/d/…",
  shopify: "https://<store>.myshopify.com/admin/products/123",
  other: "https://…",
};

interface PendingLink {
  kind: EvidenceKind;
  url: string;
  caption?: string;
}

interface Props {
  task: Task;
  users: DirectoryUser[];
  defaultOwnerId: number | null;
  onClose: () => void;
  onBlocked: () => void;
}

export default function BlockTaskModal({ task, users, defaultOwnerId, onClose, onBlocked }: Props) {
  const [reason, setReason] = useState("");
  const [description, setDescription] = useState("");
  const [ownerId, setOwnerId] = useState<number | null>(defaultOwnerId ?? task.escalation_owner_id);
  const [links, setLinks] = useState<PendingLink[]>([]);
  const [draft, setDraft] = useState<PendingLink>({ kind: "screenshot", url: "" });
  const [uploads, setUploads] = useState<{ id: number; name: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("collapseSidebar"));
  }, []);

  const proofCount = links.length + uploads.length;

  const addLink = () => {
    if (!draft.url.trim()) return;
    setLinks((current) => [...current, { ...draft, url: draft.url.trim() }]);
    setDraft({ kind: draft.kind, url: "" });
    setErrors([]);
  };

  /* A file has to exist somewhere before it can be cited as proof, so it is
     uploaded immediately against the task with the 'blocked' context. If the
     report is then abandoned the evidence still stands on its own — which is
     the honest outcome: the screenshot was real. */
  const onFile = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    setErrors([]);
    try {
      const kind = file.type.startsWith("video/")
        ? "video"
        : file.type.startsWith("image/")
          ? "screenshot"
          : "document";
      const saved = await taskApi.uploadEvidence(task.id, file, kind as any, "blocked");
      setUploads((current) => [...current, { id: saved.id, name: saved.filename || file.name }]);
    } catch (err) {
      setErrors(err instanceof TaskApiError ? (err.isFixable ? err.missing : [err.message]) : ["Upload failed"]);
    } finally {
      setUploading(false);
    }
  };

  const removeUpload = async (evidenceId: number) => {
    try {
      await taskApi.deleteEvidence(task.id, evidenceId);
      setUploads((current) => current.filter((item) => item.id !== evidenceId));
    } catch (err) {
      setErrors([err instanceof Error ? err.message : "Could not remove that file"]);
    }
  };

  const submit = async () => {
    setSaving(true);
    setErrors([]);
    try {
      await taskApi.block(task.id, {
        blocked_reason: reason.trim(),
        detailed_description: description.trim(),
        escalation_owner_id: ownerId,
        /* Uploads are already attached server-side; only the links still need
           sending. The server counts both when it checks for proof. */
        evidence: links,
        version: task.version,
      });
      onBlocked();
    } catch (err) {
      if (err instanceof TaskApiError) {
        setErrors(err.isFixable ? err.missing : [err.message]);
      } else {
        setErrors(["Could not report the blocker. Try again."]);
      }
      setSaving(false);
    }
  };

  /* Shown as guidance next to each field, not as a gate on submit. */
  const shortDescription = description.trim().length > 0 && description.trim().length < MIN_DESCRIPTION;

  return (
    <div
      className="tdo-dialog-scrim fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-dark-bg2 border border-dark-border rounded-lg w-full max-w-xl max-h-[90vh]
                   flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between px-4 py-3 border-b border-dark-border">
          <div>
            <h2 className="text-sm font-semibold text-dark-text">Report a blocker</h2>
            <p className="text-[10px] text-dark-text3 mt-0.5">
              {task.display_id} — {task.title}
            </p>
          </div>
          <button onClick={onClose} className="text-dark-text3 hover:text-dark-text" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
          <p className="text-[10px] text-dark-text3 border-l-2 border-amber-500/50 pl-2">
            A blocker needs evidence so the person who picks it up can see what you saw.
            The server checks all four fields before the task moves.
          </p>

          {errors.length > 0 && (
            <div className="border border-red-500/40 bg-red-500/10 rounded p-2.5">
              <p className="text-[11px] text-red-300 font-medium flex items-center gap-1 mb-1">
                <AlertCircle className="w-3.5 h-3.5" />
                {errors.length === 1 ? "Cannot report yet" : `${errors.length} things still needed`}
              </p>
              <ul className="list-disc list-inside space-y-0.5">
                {errors.map((message) => (
                  <li key={message} className="text-[10px] text-red-200">
                    {message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <label className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wider text-dark-text3">
              Reason <span className="text-red-400">*</span>
            </span>
            <input
              className={FIELD}
              placeholder="e.g. Shopify API rate limited"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wider text-dark-text3">
              What happened <span className="text-red-400">*</span>
            </span>
            <textarea
              className={`${FIELD} h-24 resize-none`}
              placeholder="What you tried, and exactly where it failed."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <span
              className={`text-[9px] tabular-nums ${
                shortDescription ? "text-amber-300" : "text-dark-text3"
              }`}
            >
              {description.trim().length}/{MIN_DESCRIPTION} characters minimum
            </span>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wider text-dark-text3">
              Escalation owner <span className="text-red-400">*</span>
            </span>
            <select
              className={FIELD}
              value={ownerId ?? ""}
              onChange={(e) => setOwnerId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">Select who should pick this up</option>
              {users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name} ({user.role})
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-2">
            <span className="text-[10px] uppercase tracking-wider text-dark-text3">
              Proof <span className="text-red-400">*</span>
              <span className="ml-1 text-dark-text3 normal-case tracking-normal">
                ({proofCount} attached)
              </span>
            </span>

            {(links.length > 0 || uploads.length > 0) && (
              <ul className="flex flex-col gap-1">
                {uploads.map((file) => (
                  <li
                    key={`f-${file.id}`}
                    className="flex items-center gap-2 bg-dark-bg3 border border-dark-border rounded px-2 py-1"
                  >
                    <Paperclip className="w-3 h-3 text-dark-text3 shrink-0" />
                    <span className="text-[10px] text-dark-text truncate flex-1">{file.name}</span>
                    <button
                      onClick={() => removeUpload(file.id)}
                      className="text-dark-text3 hover:text-red-400"
                      aria-label={`Remove ${file.name}`}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </li>
                ))}
                {links.map((link, index) => (
                  <li
                    key={`l-${index}`}
                    className="flex items-center gap-2 bg-dark-bg3 border border-dark-border rounded px-2 py-1"
                  >
                    <Link2 className="w-3 h-3 text-dark-text3 shrink-0" />
                    <span className="text-[9px] text-dark-text3 shrink-0">
                      {EVIDENCE_LABEL[link.kind]}
                    </span>
                    <span className="text-[10px] text-dark-text truncate flex-1">{link.url}</span>
                    <button
                      onClick={() => setLinks((current) => current.filter((_, i) => i !== index))}
                      className="text-dark-text3 hover:text-red-400"
                      aria-label="Remove link"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex gap-1.5">
              <select
                className={`${FIELD} w-32`}
                value={draft.kind}
                onChange={(e) => setDraft({ ...draft, kind: e.target.value as EvidenceKind })}
              >
                {(Object.keys(EVIDENCE_LABEL) as EvidenceKind[]).map((kind) => (
                  <option key={kind} value={kind}>
                    {EVIDENCE_LABEL[kind]}
                  </option>
                ))}
              </select>
              <input
                className={FIELD}
                placeholder={LINK_HINT[draft.kind]}
                value={draft.url}
                onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addLink();
                  }
                }}
              />
              <button
                onClick={addLink}
                disabled={!draft.url.trim()}
                className="px-2.5 py-1.5 text-[10px] rounded border border-dark-border bg-dark-bg3
                           text-dark-text2 hover:text-dark-text disabled:opacity-40 whitespace-nowrap"
              >
                Add link
              </button>
            </div>

            <label
              className="flex items-center justify-center gap-1.5 border border-dashed border-dark-border
                         rounded py-2 text-[10px] text-dark-text3 hover:border-dark-accent
                         hover:text-dark-text cursor-pointer"
            >
              {(
                <Upload className="w-3 h-3" />
              )}
              {uploading ? "Uploading…" : "or upload a screenshot / video / document"}
              <input
                type="file"
                className="hidden"
                accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,application/pdf"
                onChange={(e) => {
                  onFile(e.target.files?.[0] ?? null);
                  e.target.value = "";
                }}
              />
            </label>
            <p className="text-[9px] text-dark-text3">
              Accepted: {UPLOADABLE_KINDS.join(", ")} uploads up to 25 MB, or links to Google
              Drive/Sheets, Loom, or a Shopify admin page.
            </p>
          </div>
        </div>

        <footer className="flex items-center justify-end gap-2 px-4 py-3 border-t border-dark-border">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-[11px] rounded border border-dark-border text-dark-text2
                       hover:text-dark-text"
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={saving}
            className="px-3 py-1.5 text-[11px] rounded bg-red-600 text-white hover:bg-red-500
                       disabled:opacity-50 flex items-center gap-1.5"
           aria-busy={saving}>
            {saving && <Clock className="w-3 h-3" />}
             {saving ? "Working…" : "Mark as blocked"} </button>
        </footer>
      </div>
    </div>
  );
}
