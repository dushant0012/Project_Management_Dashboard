"""
Google Drive Service — handles authentication and interaction with Google Drive API v3.
"""
import io
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Dict, Any, List, Tuple, Optional
from googleapiclient.discovery import build
from googleapiclient.http import MediaIoBaseDownload, MediaIoBaseUpload
from google_auth_oauthlib.flow import Flow
from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request

from config import Settings, PROJECT_ROOT, BACKEND_DIR
from database import get_db

DRIVE_OAUTH_SCOPE = "https://www.googleapis.com/auth/drive"
SHEETS_READ_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly"
SCOPES = [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/spreadsheets.readonly",
]
GOOGLE_DRIVE_TOKEN_JSON = PROJECT_ROOT / "backend" / "drive_token.json"

_credentials = None
_credentials_lock = threading.Lock()
_thread_local = threading.local()

# In-memory OAuth state -> dashboard user id (for the consent callback).
# Survives the few seconds between redirect and callback; a restart just forces a retry.
_pending_states: Dict[str, Dict[str, Any]] = {}
_pending_states_lock = threading.Lock()


def _token_has_required_scopes(token_path: Path, required_scopes: List[str]) -> bool:
    try:
        with open(token_path) as f:
            data = json.load(f)
    except Exception:
        return True

    token_scopes = set(data.get("scopes") or [])
    return not token_scopes or set(required_scopes).issubset(token_scopes)


def _backend_path(value: str) -> Path:
    path = Path(value)
    if not path.is_absolute():
        path = BACKEND_DIR / path
    return path


def _service_account_sources() -> List[str]:
    """Env paths first, then the usual backend files. A set Drive path must not hide the other account file."""
    sources: List[str] = []
    for key in ("GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON", "GOOGLE_SERVICE_ACCOUNT_JSON"):
        value = (os.getenv(key) or "").strip()
        if value and value not in sources:
            sources.append(value)
    for path in (BACKEND_DIR / "drive-service-account.json", BACKEND_DIR / "service_account.json"):
        text = str(path)
        if text not in sources:
            sources.append(text)
    return sources


def _read_service_account_info(source: str) -> Optional[dict]:
    if source.strip().startswith("{"):
        return json.loads(source)
    path = _backend_path(source)
    if path.is_dir():
        print(f"[Drive] Skipping service account path because it is a directory: {path}")
        return None
    if not path.is_file():
        return None
    with open(path) as f:
        return json.load(f)


def _load_credentials():
    credentials = None
    from google.oauth2 import service_account as sa_mod

    for source in _service_account_sources():
        try:
            info = _read_service_account_info(source)
        except Exception as e:
            print(f"[Drive] Service account load failed for {source}: {e}")
            continue
        if not info:
            continue
        try:
            credentials = sa_mod.Credentials.from_service_account_info(info, scopes=SCOPES)
            print(f"[Drive] Using service account: {info.get('client_email', '?')}")
            break
        except Exception as e:
            print(f"[Drive] Service account load failed for {source}: {e}")

    # Fallback to OAuth2. Browser login only runs when explicitly enabled; a
    # headless server cannot complete InstalledAppFlow.run_local_server.
    if credentials is None:
        token_path = GOOGLE_DRIVE_TOKEN_JSON
        sheets_token = _backend_path(os.getenv("GOOGLE_SHEETS_TOKEN_JSON", str(BACKEND_DIR / "sheets_token.json")))
        src_token = token_path if token_path.is_file() else sheets_token
        creds_path = _backend_path(os.getenv("GOOGLE_CREDENTIALS_JSON", str(BACKEND_DIR / "credentials.json")))

        if src_token.is_file():
            from google.oauth2.credentials import Credentials
            from google.auth.transport.requests import Request

            if not _token_has_required_scopes(src_token, [DRIVE_OAUTH_SCOPE]):
                print(f"[Drive] Ignoring OAuth token without Drive scope: {src_token}")
            else:
                credentials = Credentials.from_authorized_user_file(str(src_token), SCOPES)
                if credentials and credentials.expired and credentials.refresh_token:
                    try:
                        credentials.refresh(Request())
                        with open(token_path, "w") as f:
                            f.write(credentials.to_json())
                    except Exception as e:
                        print(f"[Drive] OAuth2 token refresh failed: {e}")
                        credentials = None
        elif src_token.exists():
            print(f"[Drive] Ignoring OAuth token path because it is not a file: {src_token}")

        if credentials is None and creds_path.is_dir():
            print(
                f"[Drive] {creds_path} is a directory, not an OAuth client file. "
                "Remove that directory and put the real credentials.json file in its place, "
                "or configure a service account JSON file."
            )
        elif credentials is None and creds_path.is_file():
            if not Settings.GOOGLE_ALLOW_LOCAL_OAUTH:
                print(
                    f"[Drive] OAuth client file found at {creds_path}, but browser login is disabled. "
                    "Use a service account on the server, or set GOOGLE_ALLOW_LOCAL_OAUTH=true for a one-off local login."
                )
            else:
                from google_auth_oauthlib.flow import InstalledAppFlow
                flow = InstalledAppFlow.from_client_secrets_file(str(creds_path), SCOPES)
                credentials = flow.run_local_server(port=0)
                with open(token_path, "w") as f:
                    f.write(credentials.to_json())

    if credentials is None:
        raise RuntimeError(
            "No Google Drive credentials found. "
            f"Checked service account files under {BACKEND_DIR} and {BACKEND_DIR / 'credentials.json'}. "
            "If credentials.json is a directory, delete it and restore the JSON file, "
            "or set GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON to a real service-account JSON file."
        )
    return credentials


def get_credentials():
    global _credentials
    if _credentials is not None:
        return _credentials
    with _credentials_lock:
        if _credentials is not None:
            return _credentials
        _credentials = _load_credentials()
        return _credentials


def get_drive_service():
    """Build a thread-local Google Drive API client v3."""
    if not hasattr(_thread_local, "service"):
        creds = get_credentials()
        _thread_local.service = build("drive", "v3", credentials=creds, cache_discovery=False)
    return _thread_local.service


# ── Per-user OAuth (Google sign-in so uploads use the owner's own quota) ──


def get_oauth_client_config() -> dict:
    """Load the OAuth 2.0 web client config (client_id / secret / redirect URIs)."""
    cfg_env = os.getenv("GOOGLE_DRIVE_OAUTH_CLIENT_SECRET_JSON", "")
    cfg_path = Path(cfg_env) if cfg_env else BACKEND_DIR / "client_secret_drive.json"
    if not cfg_path.is_absolute():
        cfg_path = BACKEND_DIR / cfg_path
    if not cfg_path.exists():
        raise RuntimeError(
            f"Missing OAuth client secrets for Drive sign-in: {cfg_path}. "
            "Download client_secret_drive.json from Google Cloud Console."
        )
    with open(cfg_path) as f:
        data = json.load(f)
    return data["web"]


def get_user_authorization_url(user_id: int) -> str:
    """Build the Google consent URL for the given dashboard user."""
    cfg = get_oauth_client_config()
    flow = Flow.from_client_config(
        {"web": cfg},
        scopes=SCOPES,
        redirect_uri=cfg["redirect_uris"][0],
    )
    auth_url, state = flow.authorization_url(
        access_type="offline",
        include_granted_scopes="true",
        prompt="consent",
    )
    with _pending_states_lock:
        # Keep the Flow so the same PKCE code_verifier is reused at token exchange time.
        _pending_states[state] = {"user_id": int(user_id), "ts": time.time(), "flow": flow}
    return auth_url


def exchange_code_for_token(code: str, state: str) -> Tuple[int, Dict[str, Any]]:
    """Exchange the OAuth authorization code for tokens. Returns (user_id, token_dict)."""
    with _pending_states_lock:
        entry = _pending_states.pop(state, None)
    if not entry:
        raise ValueError("Invalid or expired OAuth state")
    flow = entry.get("flow")
    if not flow:
        raise ValueError("Missing OAuth flow for state")
    flow.fetch_token(code=code)
    creds = flow.credentials
    return int(entry["user_id"]), _creds_to_dict(creds)


def _creds_to_dict(creds) -> Dict[str, Any]:
    return {
        "token": creds.token,
        "refresh_token": getattr(creds, "refresh_token", None),
        "token_uri": creds.token_uri,
        "client_id": creds.client_id,
        "client_secret": creds.client_secret,
        "scopes": creds.scopes,
    }


def store_user_token(user_id: int, google_email: str, token_dict: Dict[str, Any]) -> None:
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO drive_oauth (user_id, google_email, token_json, updated_at)
            VALUES (?, ?, ?, datetime('now'))
            ON CONFLICT(user_id) DO UPDATE SET
                google_email = excluded.google_email,
                token_json = excluded.token_json,
                updated_at = datetime('now')
            """,
            (int(user_id), google_email, json.dumps(token_dict)),
        )


def get_user_token(user_id: int) -> Optional[Dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute(
            "SELECT token_json, google_email FROM drive_oauth WHERE user_id = ?",
            (int(user_id),),
        ).fetchone()
    if not row:
        return None
    return {"token_json": json.loads(row["token_json"]), "google_email": row["google_email"]}


def get_user_drive_service(user_id: int):
    """Build a Drive client authenticated as the given dashboard user (OAuth). Returns None if not linked."""
    info = get_user_token(user_id)
    if not info:
        return None
    token_dict = info["token_json"]
    if not token_dict.get("refresh_token"):
        return None
    creds = Credentials(
        token=token_dict.get("token"),
        refresh_token=token_dict.get("refresh_token"),
        token_uri=token_dict.get("token_uri"),
        client_id=token_dict.get("client_id"),
        client_secret=token_dict.get("client_secret"),
        scopes=token_dict.get("scopes") or SCOPES,
    )
    if creds.expired and creds.refresh_token:
        creds.refresh(Request())
        store_user_token(int(user_id), info["google_email"], _creds_to_dict(creds))
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def get_user_sheets_service(user_id: int):
    """Build a Sheets client from the same stored per-user OAuth token used for Drive."""
    info = get_user_token(user_id)
    if not info:
        raise PermissionError("Connect Google Drive first so Designer can read Google Sheets.")
    token_dict = info["token_json"]
    scopes = token_dict.get("scopes") or []
    if SHEETS_READ_SCOPE not in scopes:
        raise PermissionError("Reconnect Google Drive once to allow Designer to read Google Sheets.")
    creds = Credentials(
        token=token_dict.get("token"),
        refresh_token=token_dict.get("refresh_token"),
        token_uri=token_dict.get("token_uri"),
        client_id=token_dict.get("client_id"),
        client_secret=token_dict.get("client_secret"),
        scopes=scopes,
    )
    if creds.expired and creds.refresh_token:
        creds.refresh(Request())
        store_user_token(int(user_id), info["google_email"], _creds_to_dict(creds))
    return build("sheets", "v4", credentials=creds, cache_discovery=False)


def get_drive_user_email(user_id: int) -> str:
    """Fetch the linked Google account email from the Drive 'about' endpoint."""
    service = get_user_drive_service(user_id)
    if not service:
        return ""
    try:
        about = service.about().get(fields="user").execute()
        return (about.get("user") or {}).get("emailAddress", "") or ""
    except Exception:
        return ""


def revoke_user_token(user_id: int) -> None:
    """Revoke the Google refresh token and remove the stored link."""
    info = get_user_token(user_id)
    if info:
        refresh_token = info["token_json"].get("refresh_token")
        if refresh_token:
            try:
                import urllib.parse
                import urllib.request
                req = urllib.request.Request(
                    "https://oauth2.googleapis.com/revoke",
                    data=urllib.parse.urlencode({"token": refresh_token}).encode(),
                    headers={"Content-Type": "application/x-www-form-urlencoded"},
                )
                urllib.request.urlopen(req)
            except Exception:
                pass
    with get_db() as conn:
        conn.execute("DELETE FROM drive_oauth WHERE user_id = ?", (int(user_id),))


def get_connection_status() -> Dict[str, Any]:
    """Test credentials by listing top 1 items."""
    try:
        service = get_drive_service()
        service.files().list(pageSize=1, fields="files(id, name)").execute()
        result: Dict[str, Any] = {"connected": True, "details": "Google Drive connection active"}
        creds = get_credentials()
        email = getattr(creds, "service_account_email", None)
        if email:
            result["serviceAccountEmail"] = email
        return result
    except Exception as e:
        return {"connected": False, "error": str(e)}


def extract_folder_id(url_or_id: str) -> str:
    """Parse folder ID from URL or return raw ID."""
    if not url_or_id or url_or_id.lower() == "root":
        return "root"

    # Google Drive "My Drive"/"Home" (root) URLs map to the API's special "root" folder.
    clean = url_or_id.split("?", 1)[0].split("#", 1)[0].lower().rstrip("/")
    if clean in ("https://drive.google.com/drive/my-drive", "https://drive.google.com/drive/home", "https://drive.google.com/drive"):
        return "root"

    # Matches /folders/([a-zA-Z0-9-_]+)
    match = re.search(r"/folders/([a-zA-Z0-9\-_]+)", url_or_id)
    if match:
        return match.group(1)
    
    # Matches ?id=([a-zA-Z0-9-_]+)
    match_id = re.search(r"[?&]id=([a-zA-Z0-9\-_]+)", url_or_id)
    if match_id:
        return match_id.group(1)
        
    return url_or_id


def list_folder_items(folder_id: str, search: str = "", limit: int = 100, page_token: str = None, global_search: bool = False, mime_type: str = "", service=None) -> Dict[str, Any]:
    """Lazy load items inside a Google Drive folder, supporting search, global search, and page tokens."""
    service = service or get_drive_service()
    
    if folder_id == "google_drive_root":
        folder_id = "root"
    elif not folder_id or folder_id == "root":
        default_url = os.getenv("GOOGLE_DRIVE_ROOT_FOLDER_URL", "root")
        folder_id = extract_folder_id(default_url)

    query_parts = ["trashed = false"]

    mime_search = (mime_type or "").strip()
    if mime_search:
        # Category search (e.g. videos/images) spans the whole drive, not the current folder.
        query_parts.append(f"mimeType contains '{mime_search}'")
        if search:
            sanitized_search = search.replace("'", "\\'")
            query_parts.append(f"name contains '{sanitized_search}'")
    elif global_search:
        if search:
            # Sanitize single quotes
            sanitized_search = search.replace("'", "\\'")
            query_parts.append(f"name contains '{sanitized_search}'")
        else:
            # If global search is requested but search query is empty, fall back to folder view
            query_parts.append(f"'{folder_id}' in parents")
    else:
        if folder_id == "root":
            # Drive root: also surface folders shared with the service account,
            # since shared top-level folders have no exposed 'root' parent.
            query_parts.append("('root' in parents or sharedWithMe = true)")
        else:
            query_parts.append(f"'{folder_id}' in parents")
        if search:
            sanitized_search = search.replace("'", "\\'")
            query_parts.append(f"name contains '{sanitized_search}'")

    query = " and ".join(query_parts)
    
    list_kwargs = {
        "q": query,
        "pageSize": limit,
        "fields": "nextPageToken, files(id, name, mimeType, thumbnailLink, size, modifiedTime, parents)",
        "orderBy": "folder,name",
        # Service accounts have no personal storage quota — uploads/reads must work
        # through shared drives, so always surface all-drive items.
        "supportsAllDrives": True,
        "includeItemsFromAllDrives": True
    }
    
    if page_token:
        list_kwargs["pageToken"] = page_token
        
    results = service.files().list(**list_kwargs).execute()
    files = results.get("files", [])
    next_page_token = results.get("nextPageToken")
    
    # Map file keys to normalized objects
    mapped_folders = []
    mapped_files = []
    
    for f in files:
        is_folder = f.get("mimeType") == "application/vnd.google-apps.folder"
        parent_id = f.get("parents")[0] if f.get("parents") else folder_id
        item = {
            "id": f.get("id"),
            "name": f.get("name"),
            "mimeType": f.get("mimeType"),
            "thumbnailUrl": f.get("thumbnailLink"),
            "size": int(f.get("size")) if f.get("size") else None,
            "modifiedTime": f.get("modifiedTime"),
            "parentId": parent_id
        }
        if is_folder:
            mapped_folders.append(item)
        else:
            mapped_files.append(item)
            
    return {
        "folderId": folder_id,
        "folders": mapped_folders,
        "files": mapped_files,
        "nextPageToken": next_page_token
    }


def get_file_metadata(file_id: str, service=None) -> Dict[str, Any]:
    """Fetch details of a single file."""
    service = service or get_drive_service()
    f = service.files().get(
        fileId=file_id,
        fields="id, name, mimeType, size, modifiedTime, thumbnailLink, parents",
        supportsAllDrives=True
    ).execute()
    
    parent_id = f.get("parents")[0] if f.get("parents") else None
    return {
        "fileId": f.get("id"),
        "fileName": f.get("name"),
        "mimeType": f.get("mimeType"),
        "size": int(f.get("size")) if f.get("size") else None,
        "lastModified": f.get("modifiedTime"),
        "folderId": parent_id,
        "thumbnailUrl": f.get("thumbnailLink")
    }


def get_file_bytes(file_id: str, service=None) -> Tuple[bytes, str]:
    """Retrieve raw bytes of a file for proxying."""
    service = service or get_drive_service()
    
    # Get metadata for mimeType
    metadata = service.files().get(fileId=file_id, fields="name, mimeType", supportsAllDrives=True).execute()
    mime_type = metadata.get("mimeType", "application/octet-stream")
    
    # Check if Google Doc type (needs export)
    # Since we are focusing on image editing, we'll try to get media or export if standard doc
    if mime_type.startswith("application/vnd.google-apps."):
        # Standard docs must be exported. For images, they are standard files.
        # If it is a Google Drawing or similar, we can export it as PNG.
        if "drawing" in mime_type or "presentation" in mime_type:
            request = service.files().export_media(fileId=file_id, mimeType="image/png")
            mime_type = "image/png"
        else:
            raise ValueError(f"Cannot stream non-binary Google file type: {mime_type}")
    else:
        request = service.files().get_media(fileId=file_id, supportsAllDrives=True)
        
    fh = io.BytesIO()
    downloader = MediaIoBaseDownload(fh, request)
    done = False
    while not done:
        status, done = downloader.next_chunk()
        
    return fh.getvalue(), mime_type


def overwrite_file(file_id: str, file_content: bytes, mime_type: str, service=None) -> Dict[str, Any]:
    """Overwrites file binary content in Drive."""
    service = service or get_drive_service()
    fh = io.BytesIO(file_content)
    media = MediaIoBaseUpload(fh, mimetype=mime_type, resumable=True)
    
    updated = service.files().update(
        fileId=file_id,
        media_body=media,
        fields="id, name, mimeType, size, modifiedTime",
        supportsAllDrives=True
    ).execute()
    
    return {
        "fileId": updated.get("id"),
        "fileName": updated.get("name"),
        "mimeType": updated.get("mimeType"),
        "size": int(updated.get("size")) if updated.get("size") else None,
        "lastModified": updated.get("modifiedTime")
    }


def delete_file(file_id: str, service=None) -> None:
    """Permanently delete a file or folder from Google Drive."""
    service = service or get_drive_service()
    service.files().delete(fileId=file_id, supportsAllDrives=True).execute()


def create_folder_in_folder(parent_folder_id: str, folder_name: str, service=None) -> Dict[str, Any]:
    """Creates a new folder inside a parent folder."""
    service = service or get_drive_service()

    if parent_folder_id == "google_drive_root":
        parent_folder_id = "root"
    elif not parent_folder_id or parent_folder_id == "root":
        default_url = os.getenv("GOOGLE_DRIVE_ROOT_FOLDER_URL", "root")
        parent_folder_id = extract_folder_id(default_url)

    file_metadata = {
        "name": folder_name,
        "mimeType": "application/vnd.google-apps.folder",
        "parents": [parent_folder_id]
    }

    created = service.files().create(
        body=file_metadata,
        fields="id, name, mimeType, parents",
        supportsAllDrives=True
    ).execute()

    return {
        "id": created.get("id"),
        "name": created.get("name"),
        "mimeType": created.get("mimeType"),
        "parentId": parent_folder_id
    }


def create_file_in_folder(folder_id: str, file_name: str, file_content: bytes, mime_type: str, service=None) -> Dict[str, Any]:
    """Creates a new file in a specific folder."""
    service = service or get_drive_service()
    
    if folder_id == "google_drive_root":
        folder_id = "root"
    elif not folder_id or folder_id == "root":
        default_url = os.getenv("GOOGLE_DRIVE_ROOT_FOLDER_URL", "root")
        folder_id = extract_folder_id(default_url)

    file_metadata = {
        "name": file_name,
        "parents": [folder_id]
    }
    
    fh = io.BytesIO(file_content)
    media = MediaIoBaseUpload(fh, mimetype=mime_type, resumable=True)
    
    created = service.files().create(
        body=file_metadata,
        media_body=media,
        fields="id, name, mimeType, size, modifiedTime, parents",
        supportsAllDrives=True
    ).execute()
    
    return {
        "fileId": created.get("id"),
        "fileName": created.get("name"),
        "mimeType": created.get("mimeType"),
        "size": int(created.get("size")) if created.get("size") else None,
        "lastModified": created.get("modifiedTime"),
        "folderId": folder_id
    }
