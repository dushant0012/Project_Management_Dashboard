import { useEffect, useState, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import TemplateSheetPage from "./TemplateSheetPage";
import { PageLoadError } from "../components/ui/PageLoader";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { Share2, X, Globe, Lock, Plus, Trash2, User } from "lucide-react";

interface Props {
  auth: {
    user: { id?: number; name: string; role: string; email?: string } | null;
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
  };
}

interface Person {
  email: string;
  role: "viewer" | "editor";
}

function getAvatarColor(email: string) {
  const colors = [
    "bg-red-500/20 text-red-300 border-red-500/30",
    "bg-amber-500/20 text-amber-300 border-amber-500/30",
    "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
    "bg-blue-500/20 text-blue-300 border-blue-500/30",
    "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
    "bg-violet-500/20 text-violet-300 border-violet-500/30",
    "bg-pink-500/20 text-pink-300 border-pink-500/30",
  ];
  let hash = 0;
  for (let i = 0; i < email.length; i++) {
    hash = email.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
}

export default function CustomSheetPageWrapper({ auth }: Props) {
  const { sheetKey } = useParams<{ sheetKey: string }>();
  const navigate = useNavigate();
  const [meta, setMeta] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchMeta = useCallback(() => {
    if (!sheetKey) return;
    setLoading(true);
    setError("");
    api.customSheets.getMeta(sheetKey)
      .then((res) => {
        setMeta(res);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message || "Failed to load custom sheet metadata");
        setLoading(false);
      });
  }, [sheetKey]);

  useEffect(() => {
    fetchMeta();
  }, [fetchMeta]);

  if (loading || error || !meta) {
    return (
      <PageLoadingBoundary skeletonKey="custom_sheet" loading={loading} error={!!error} name="Custom sheet" variant="table" scope="page">
        {!loading && (
          <div className="flex h-full flex-col items-center justify-center bg-dark-bg p-6">
            <PageLoadError name="custom sheet" message={error || "The requested subsection configuration does not exist or you do not have permission to view it."} onRetry={fetchMeta} retrying={loading} className="!h-auto" />
            <button type="button" onClick={() => navigate("/")} className="btn-secondary text-xs">Go to Home</button>
          </div>
        )}
      </PageLoadingBoundary>
    );
  }

  const isAdmin = auth.user?.role === "admin";

  // Intercept and wrap auth checking for sheet editor access
  const customAuth = {
    ...auth,
    canEdit: (section: string) => {
      if (isAdmin) return true;
      if (meta.editor_emails) {
        const editors = meta.editor_emails.split(",").map((e: string) => e.trim().toLowerCase());
        const userEmail = auth.user?.email?.trim().toLowerCase();
        if (userEmail && editors.includes(userEmail)) return true;
        if (editors.includes("*")) return auth.canEdit(section);
        return false;
      }
      return auth.canEdit(section);
    }
  };

  const createdDate = meta.created_at ? new Date(meta.created_at).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }) : "Unknown";

  return (
    <PageLoadingBoundary skeletonKey="custom_sheet" loading={false} name="Custom sheet" variant="table" scope="page">
    <TemplateSheetPage
      auth={customAuth}
      sheetKey={meta.sheet_key}
      title={meta.label}
      description={`Custom template sheet under ${meta.section_group}`}
      editSection={meta.section_group.toLowerCase()}
      connectionLabel={`${meta.label} Connection`}
      usedIn={[meta.section_group, "Dynamic Subsections"]}
      configEnvLabel="Google Sheets Link"
      copy={{
        connectionSheetTitle: `${meta.label} Connection Sheet`,
        connectionLinkLabel: "Google Sheet Link:",
        connectionDescription: `Pulls live spreadsheet data from the connected Google Sheet.`,
      }}
      createdDate={createdDate}
      tabNameString={meta.tab_name}
      showColumnLetters={false}
      paginated={true}
      allowBulkEdit={true}
    />
    </PageLoadingBoundary>
  );
}
