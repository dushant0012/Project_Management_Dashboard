from __future__ import annotations

import base64
import hashlib
import html
import io
import json
import os
import re
import struct
import threading
import time
import zlib
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import requests
from bs4 import BeautifulSoup
from config import settings
from services.ai_monitor import track_ai_call

MAX_EXTRACT_CHARS = 30000  # Keep prompts manageable for Viktor API (was 60k, reduced to prevent timeouts)
MAX_LINK_CHARS = 12000
MAX_ZIP_FILES = 25
MAX_ZIP_TOTAL_UNCOMPRESSED = 50 * 1024 * 1024  # 50 MB safety limit
MAX_PDF_PAGES = 40  # Max pages to extract from a single PDF to prevent very long prompts
MAX_REMOTE_MEDIA_BYTES = 24 * 1024 * 1024
SHARED_VIDEO_CACHE_TTL_SECONDS = 6 * 60 * 60

_shared_video_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_shared_video_cache_lock = threading.Lock()


# ── Multi-Modal Whisper Audio & Video Transcription ───────────────────────────
# Groq (whisper-large-v3) is the primary transcription engine — it is free,
# ultra-fast, and requires only GROQ_API_KEY in backend/.env.
# No secondary AI provider is used by the internal Viktor ingestion path.

_WHISPER_SUPPORTED_EXTS = (".mp3", ".mp4", ".mpeg", ".mpga", ".m4a", ".wav", ".webm", ".ogg", ".flac")


def transcribe_audio_or_video(data: bytes, filename: str = "media.mp4", mime: str = "") -> str:
    """
    Transcribe spoken dialogue from any audio or video stream.
    Primary:  Groq Whisper (whisper-large-v3) — free, ultra-fast, ~1-2s.
    Uses Groq Whisper when GROQ_API_KEY is configured.
    Accepts MP4, WebM, MOV, MP3, WAV, M4A, OGG, AAC, FLAC up to 25 MB.
    """
    if not data:
        return ""

    # Whisper accepts up to 25 MB — trim silently if larger
    send_data = data[: 24 * 1024 * 1024]
    clean_filename = filename or "recording.mp4"
    if not any(clean_filename.lower().endswith(ext) for ext in _WHISPER_SUPPORTED_EXTS):
        clean_filename += ".mp4"

    # Resolve appropriate MIME type for Whisper
    resolved_mime = (mime or "").strip()
    if not resolved_mime or resolved_mime == "application/octet-stream":
        ext = os.path.splitext(clean_filename)[1].lower()
        mime_map = {
            ".mp3": "audio/mpeg",
            ".wav": "audio/wav",
            ".m4a": "audio/mp4",
            ".ogg": "audio/ogg",
            ".flac": "audio/flac",
            ".webm": "audio/webm",
            ".mp4": "video/mp4",
            ".mov": "video/quicktime",
        }
        resolved_mime = mime_map.get(ext, "audio/webm")

    groq_key = (settings.GROQ_API_KEY or "").strip(' "\'')
    # ── Primary: Groq Whisper ─────────────────────────────────────────────────
    if groq_key:
        started = time.perf_counter()
        try:
            resp = requests.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {groq_key}"},
                files={"file": (clean_filename, io.BytesIO(send_data), resolved_mime)},
                data={"model": settings.GROQ_WHISPER_MODEL, "response_format": "text"},
                timeout=60,
            )
            try:
                track_ai_call(
                    service="internal_viktor_chat",
                    operation="transcription",
                    model=settings.GROQ_WHISPER_MODEL,
                    input_tokens=0,
                    output_tokens=0,
                    cost_override_usd=0,
                    cost_source="unavailable",
                    context={
                        "provider": "groq",
                        "duration_ms": round((time.perf_counter() - started) * 1000),
                        "status_code": resp.status_code,
                        "bytes": len(send_data),
                    },
                )
            except Exception as monitor_exc:
                print(f"[AI Monitor] Groq transcription tracking failed: {monitor_exc}")
            if resp.ok and resp.text.strip():
                print(f"[Groq Whisper] Transcribed '{clean_filename}' ({len(send_data):,} bytes).")
                return resp.text.strip()
            print(f"[Groq Whisper] Non-OK response {resp.status_code}: {resp.text[:200]}")
        except Exception as exc:
            print(f"[Groq Whisper Error]: {exc}")

    return ""


# ── Multi-Modal Vision Image Extractor ────────────────────────────────────────
# Groq Vision (llama-3.2-11b-vision-preview) is the primary OCR engine.
# No secondary AI provider is used by the internal Viktor ingestion path.

def extract_vision_image_description(data: bytes, mime: str = "image/jpeg") -> str:
    """
    Perform deep visual analysis and OCR extraction from an image.
    Primary:  Groq Vision (llama-3.2-11b-vision-preview) — free.
    Uses Groq Vision when GROQ_API_KEY is configured.
    """
    if not data:
        return ""

    b64 = base64.b64encode(data).decode("utf-8")
    media_type = mime if mime and mime.startswith("image/") else "image/jpeg"
    vision_prompt = (
        "Analyze this image thoroughly. Transcribe all text, numbers, labels, and table contents accurately (OCR). "
        "If there are charts, diagrams, screenshots, or UI flows, describe their structure, columns, and data values in structured markdown."
    )
    vision_payload_content = [
        {"type": "text", "text": vision_prompt},
        {"type": "image_url", "image_url": {"url": f"data:{media_type};base64,{b64}"}},
    ]

    # ── Primary: Groq Vision ──────────────────────────────────────────────────
    if settings.GROQ_API_KEY:
        started = time.perf_counter()
        try:
            resp = requests.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {settings.GROQ_API_KEY}", "Content-Type": "application/json"},
                json={
                    "model": settings.GROQ_VISION_MODEL,
                    "messages": [{"role": "user", "content": vision_payload_content}],
                    "max_tokens": 1200,
                    "temperature": 0.2,
                },
                timeout=30,
            )
            try:
                usage = resp.json().get("usage") if resp.ok else {}
                track_ai_call(
                    service="internal_viktor_chat",
                    operation="vision",
                    model=settings.GROQ_VISION_MODEL,
                    input_tokens=int((usage or {}).get("prompt_tokens") or 0),
                    output_tokens=int((usage or {}).get("completion_tokens") or 0),
                    cost_override_usd=0,
                    cost_source="unavailable",
                    context={
                        "provider": "groq",
                        "duration_ms": round((time.perf_counter() - started) * 1000),
                        "status_code": resp.status_code,
                    },
                )
            except Exception as monitor_exc:
                print(f"[AI Monitor] Groq vision tracking failed: {monitor_exc}")
            if resp.ok:
                choices = resp.json().get("choices") or []
                if choices and choices[0].get("message", {}).get("content"):
                    return choices[0]["message"]["content"].strip()
        except Exception as exc:
            print(f"[Groq Vision Error]: {exc}")

    return ""


def decode_bytes(data: bytes, limit: int = MAX_EXTRACT_CHARS) -> str:
    """Decode raw bytes into clean string using common text encodings."""
    text = ""
    for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text[:limit]


# ── Advanced PDF Extraction ───────────────────────────────────────────────────

def _extract_pdf_with_pypdf(data: bytes, limit: int = MAX_EXTRACT_CHARS) -> str:
    """Attempt extraction using pypdf if available."""
    try:
        import pypdf

        reader = pypdf.PdfReader(io.BytesIO(data))
        total_pages = len(reader.pages)
        pages_text: list[str] = []
        for i, page in enumerate(reader.pages[:MAX_PDF_PAGES]):
            page_content = page.extract_text() or ""
            if page_content.strip():
                pages_text.append(f"--- Page {i + 1} ---\n{page_content.strip()}")
            if len("\n\n".join(pages_text)) >= limit:
                break
        result = "\n\n".join(pages_text)[:limit]
        if total_pages > MAX_PDF_PAGES:
            result += f"\n\n[Note: PDF has {total_pages} pages total; only first {MAX_PDF_PAGES} pages extracted to keep response concise.]"
        return result
    except Exception:
        return ""


def _parse_to_unicode_cmap(cmap_data: bytes) -> dict[str, str]:
    """Parse a PDF /ToUnicode CMap stream to map font glyph codes to unicode characters."""
    mapping: dict[str, str] = {}
    try:
        text = cmap_data.decode("latin1", errors="ignore")
        # 1. beginbfchar ... endbfchar
        for block in re.findall(r"beginbfchar(.*?)endbfchar", text, re.DOTALL):
            for match in re.finditer(r"<([0-9a-fA-F]+)>\s+<([0-9a-fA-F]+)>", block):
                src = match.group(1).upper()
                dst_hex = match.group(2)
                try:
                    dst_bytes = bytes.fromhex(dst_hex)
                    dst_char = dst_bytes.decode("utf-16-be", errors="ignore") or dst_bytes.decode("latin1", errors="ignore")
                    mapping[src] = dst_char
                except Exception:
                    pass

        # 2. beginbfrange ... endbfrange
        for block in re.findall(r"beginbfrange(.*?)endbfrange", text, re.DOTALL):
            for match in re.finditer(r"<([0-9a-fA-F]+)>\s+<([0-9a-fA-F]+)>\s+<([0-9a-fA-F]+)>", block):
                start = int(match.group(1), 16)
                end = int(match.group(2), 16)
                dst_start = int(match.group(3), 16)
                for code in range(start, min(end + 1, start + 256)):
                    src = f"{code:04X}"
                    dst_val = dst_start + (code - start)
                    try:
                        dst_char = chr(dst_val)
                        mapping[src] = dst_char
                    except Exception:
                        pass
    except Exception:
        pass
    return mapping


def _decode_hex_string(hex_str: str, cmap: dict[str, str] | None = None) -> str:
    """Decode a hex string from PDF <...> operator."""
    clean_hex = re.sub(r"[^0-9a-fA-F]", "", hex_str)
    if not clean_hex:
        return ""
    if len(clean_hex) % 2 != 0:
        clean_hex += "0"

    # 1. Try CMap lookup if 4-digit or 2-digit glyph codes
    if cmap:
        out = []
        if len(clean_hex) % 4 == 0:
            for i in range(0, len(clean_hex), 4):
                code = clean_hex[i:i+4].upper()
                out.append(cmap.get(code, ""))
            mapped = "".join(out)
            if mapped.strip():
                return mapped

    # 2. Try UTF-16BE (common for modern digital PDFs)
    try:
        raw_bytes = bytes.fromhex(clean_hex)
        if len(raw_bytes) >= 2 and len(raw_bytes) % 2 == 0:
            utf16_text = raw_bytes.decode("utf-16-be", errors="strict")
            if any(c.isalnum() for c in utf16_text):
                return utf16_text
    except Exception:
        pass

    # 3. Try UTF-8 or Latin1
    try:
        raw_bytes = bytes.fromhex(clean_hex)
        latin_text = raw_bytes.decode("latin1", errors="ignore")
        if any(c.isalnum() for c in latin_text):
            return latin_text
    except Exception:
        pass

    return ""


def _unescape_pdf_literal(raw: str) -> str:
    """Unescape PDF literal string escaped sequences."""
    s = raw
    s = s.replace(r"\n", "\n").replace(r"\r", "\r").replace(r"\t", "\t")
    s = s.replace(r"\b", "\b").replace(r"\f", "\f")
    s = s.replace(r"\(", "(").replace(r"\)", ")").replace(r"\\", "\\")
    return s


def _extract_pdf_pure_python(data: bytes, limit: int = MAX_EXTRACT_CHARS) -> str:
    """
    Complete pure Python PDF text extraction engine.
    Extracts all stream objects (including FlateDecode, ObjStm, and CMaps),
    decodes text operators (Tj, TJ, ', \"), and formats page sections.
    """
    # 1. Find and decompress all stream objects
    decompressed_streams: list[bytes] = []
    cmaps: dict[str, str] = {}

    stream_pattern = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.DOTALL)
    for match in stream_pattern.finditer(data):
        raw_bytes = match.group(1)
        decompressed: bytes = b""
        for wbits in (zlib.MAX_WBITS, -zlib.MAX_WBITS):
            try:
                decompressed = zlib.decompress(raw_bytes, wbits)
                break
            except Exception:
                continue
        if not decompressed:
            decompressed = raw_bytes

        decompressed_streams.append(decompressed)
        if b"beginbfchar" in decompressed or b"beginbfrange" in decompressed:
            cmaps.update(_parse_to_unicode_cmap(decompressed))

    # 2. Extract text from all BT ... ET content blocks across decompressed streams
    extracted_paragraphs: list[str] = []
    
    for stream in decompressed_streams:
        if b"BT" not in stream or b"ET" not in stream:
            continue

        bt_blocks = re.findall(rb"BT(.*?)ET", stream, re.DOTALL)
        for block in bt_blocks:
            current_line_tokens: list[str] = []
            
            # Match (text) Tj, (text) ', (text) "
            for paren_match in re.findall(rb"\(([^)]*)\)\s*(?:Tj|'|\")", block):
                try:
                    raw_str = paren_match.decode("latin1", errors="ignore")
                    clean = _unescape_pdf_literal(raw_str).strip()
                    if clean:
                        current_line_tokens.append(clean)
                except Exception:
                    pass

            # Match <hex> Tj
            for hex_match in re.findall(rb"<([0-9a-fA-F]+)>\s*(?:Tj|'|\")", block):
                try:
                    decoded = _decode_hex_string(hex_match.decode("ascii", errors="ignore"), cmaps)
                    if decoded.strip():
                        current_line_tokens.append(decoded.strip())
                except Exception:
                    pass

            # Match Array text [ ... ] TJ (contains both (str) and <hex>)
            for array_match in re.findall(rb"\[(.*?)\]\s*TJ", block, re.DOTALL):
                # Find all (text) or <hex> inside the array
                tokens = re.findall(rb"\(([^)]*)\)|<([0-9a-fA-F]+)>", array_match)
                array_parts: list[str] = []
                for lit, hx in tokens:
                    if lit:
                        raw_str = lit.decode("latin1", errors="ignore")
                        array_parts.append(_unescape_pdf_literal(raw_str))
                    elif hx:
                        array_parts.append(_decode_hex_string(hx.decode("ascii", errors="ignore"), cmaps))
                
                joined_array = "".join(array_parts).strip()
                if joined_array:
                    current_line_tokens.append(joined_array)

            if current_line_tokens:
                line_str = " ".join(current_line_tokens).strip()
                if line_str and len(line_str) > 1:
                    extracted_paragraphs.append(line_str)

        if len("\n".join(extracted_paragraphs)) >= limit:
            break

    if extracted_paragraphs:
        full_text = "\n\n".join(extracted_paragraphs)
        full_text = re.sub(r"[ \t]+", " ", full_text)
        full_text = re.sub(r"\n{3,}", "\n\n", full_text).strip()
        if len(full_text) > 30:
            return full_text[:limit]

    # 3. Fallback: scan decompressed streams for printable readable words
    fallback_words: list[str] = []
    for stream in decompressed_streams:
        # Match printable sequences of ASCII
        words = re.findall(rb"[A-Za-z0-9][A-Za-z0-9 ,.!?:;/\-_+=@#$%&*()]{3,}", stream)
        for w in words:
            try:
                decoded_w = w.decode("utf-8", errors="ignore").strip()
                if len(decoded_w) >= 3 and not decoded_w.startswith("Font") and not decoded_w.startswith("ProcSet"):
                    fallback_words.append(decoded_w)
            except Exception:
                pass
        if len(" ".join(fallback_words)) >= limit:
            break

    if fallback_words:
        cleaned_fallback = " ".join(fallback_words)
        return re.sub(r"\s+", " ", cleaned_fallback).strip()[:limit]

    return ""


def extract_pdf_text(path_or_bytes: Path | bytes, limit: int = MAX_EXTRACT_CHARS) -> str:
    """Extract readable text from a PDF file using pypdf or full pure Python parser."""
    try:
        data = (
            path_or_bytes.read_bytes()
            if isinstance(path_or_bytes, Path)
            else path_or_bytes
        )
        if not data:
            return ""

        # 1. Try pypdf if installed
        text = _extract_pdf_with_pypdf(data, limit=limit)
        if text.strip():
            return text

        # 2. Pure Python complete PDF stream & CMap parser
        text = _extract_pdf_pure_python(data, limit=limit)
        return text.strip()[:limit]
    except Exception as exc:
        print(f"[AIAssistantExtractors] PDF extract failed: {exc}")
        return ""


# ── Office & Document Extraction ──────────────────────────────────────────────

def extract_docx_text(path_or_bytes: Path | bytes, limit: int = MAX_EXTRACT_CHARS) -> str:
    """Extract text from Word .docx file."""
    import zipfile

    try:
        source = (
            path_or_bytes
            if isinstance(path_or_bytes, Path)
            else io.BytesIO(path_or_bytes)
        )
        with zipfile.ZipFile(source) as archive:
            xml = archive.read("word/document.xml").decode("utf-8", errors="ignore")
        text = re.sub(r"<w:tab\s*/>", "\t", xml)
        text = re.sub(r"</w:p>", "\n", text)
        text = re.sub(r"<[^>]+>", "", text)
        return html.unescape(re.sub(r"\s+", " ", text).strip())[:limit]
    except Exception:
        return ""


def extract_xlsx_text(path_or_bytes: Path | bytes, limit: int = MAX_EXTRACT_CHARS) -> str:
    """Extract text from Excel .xlsx file."""
    try:
        from openpyxl import load_workbook

        source = (
            path_or_bytes
            if isinstance(path_or_bytes, Path)
            else io.BytesIO(path_or_bytes)
        )
        workbook = load_workbook(source, read_only=True, data_only=True)
        rows: list[str] = []
        for sheet in workbook.worksheets[:5]:
            rows.append(f"### Sheet: {sheet.title}")
            for row in sheet.iter_rows(max_row=50, max_col=15, values_only=True):
                values = [str(value) for value in row if value is not None and str(value).strip()]
                if values:
                    rows.append(" | ".join(values))
                if len("\n".join(rows)) >= limit:
                    break
        return "\n".join(rows)[:limit]
    except Exception:
        return ""


# ── ZIP & Folder Extraction ───────────────────────────────────────────────────

def extract_zip_archive(path_or_bytes: Path | bytes, limit: int = MAX_EXTRACT_CHARS) -> tuple[str, list[dict[str, Any]]]:
    """
    Unpack a .zip archive (representing a folder or bundle),
    generate a directory tree, and extract text from supported documents inside.
    """
    import zipfile

    source = (
        path_or_bytes
        if isinstance(path_or_bytes, Path)
        else io.BytesIO(path_or_bytes)
    )

    files_summary: list[dict[str, Any]] = []
    text_sections: list[str] = []
    tree_lines: list[str] = ["📁 Archive Folder Contents:"]
    total_uncompressed = 0

    try:
        with zipfile.ZipFile(source) as archive:
            entries = sorted(archive.infolist(), key=lambda e: e.filename)
            for entry in entries[:MAX_ZIP_FILES]:
                filename = entry.filename
                if filename.startswith("__MACOSX") or filename.endswith(".DS_Store"):
                    continue
                if entry.is_dir():
                    tree_lines.append(f"  📁 {filename}")
                    continue

                total_uncompressed += entry.file_size
                if total_uncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED:
                    tree_lines.append("  ⚠️ [Remaining files skipped: archive size exceeds limit]")
                    break

                tree_lines.append(f"  📄 {filename} ({entry.file_size:,} bytes)")

                # Check if we should extract text from this file
                ext = Path(filename).suffix.lower()
                extracted_content = ""

                try:
                    file_data = archive.read(entry)
                    if ext in {".txt", ".md", ".csv", ".json", ".xml", ".py", ".ts", ".js", ".html"}:
                        extracted_content = decode_bytes(file_data, limit=8000)
                    elif ext == ".pdf":
                        extracted_content = extract_pdf_text(file_data, limit=8000)
                    elif ext == ".docx":
                        extracted_content = extract_docx_text(file_data, limit=8000)
                    elif ext == ".xlsx":
                        extracted_content = extract_xlsx_text(file_data, limit=8000)
                except Exception as exc:
                    extracted_content = f"[Extraction error: {exc}]"

                if extracted_content:
                    text_sections.append(f"#### File: `{filename}`\n```\n{extracted_content}\n```")

                files_summary.append({
                    "path": filename,
                    "size": entry.file_size,
                    "has_text": bool(extracted_content),
                })

        tree_text = "\n".join(tree_lines)
        full_content = f"{tree_text}\n\n" + "\n\n".join(text_sections)
        return full_content[:limit], files_summary
    except Exception as exc:
        return f"[ZIP Archive could not be read: {exc}]", []


# ── Loom Link Metadata & Video Transcription ─────────────────────────────────

def _clean_loom_vtt(raw_vtt: str) -> str:
    """Convert Loom WebVTT captions into compact, editable plain text."""
    lines: list[str] = []
    for raw_line in raw_vtt.lstrip("\ufeff").splitlines():
        line = raw_line.strip()
        if (
            not line
            or line.startswith("WEBVTT")
            or "-->" in line
            or re.fullmatch(r"\d+", line)
            or re.match(r"^(?:Kind|Language):", line, re.I)
        ):
            continue
        line = html.unescape(re.sub(r"<[^>]+>", "", line)).strip()
        if line and (not lines or lines[-1] != line):
            lines.append(line)
    return re.sub(r"\s+", " ", " ".join(lines)).strip()[:MAX_EXTRACT_CHARS]


def _loom_apollo_state(page_html: str) -> dict[str, Any]:
    """Read the public Apollo cache embedded in a Loom share page."""
    marker = "window.__APOLLO_STATE__"
    marker_index = page_html.find(marker)
    if marker_index < 0:
        return {}
    assignment_index = page_html.find("=", marker_index + len(marker))
    object_index = page_html.find("{", assignment_index + 1)
    if assignment_index < 0 or object_index < 0:
        return {}
    try:
        state, _ = json.JSONDecoder().raw_decode(page_html[object_index:])
        return state if isinstance(state, dict) else {}
    except (TypeError, ValueError, json.JSONDecodeError):
        return {}


def _loom_signed_caption_url(page_html: str, loom_id: str) -> tuple[str, str]:
    """Return Loom's signed public VTT URL and a resolution error code."""
    state = _loom_apollo_state(page_html)
    details: dict[str, Any] | None = None
    for key, value in state.items():
        if not str(key).startswith("VideoTranscriptDetails:") or not isinstance(value, dict):
            continue
        if str(value.get("video_id") or value.get("s3_id") or "") == loom_id:
            details = value
            break

    if not details:
        return "", "transcript_unavailable"

    status = str(details.get("transcription_status") or "").lower()
    if status and status != "success":
        error_code = "transcript_processing" if status in {"pending", "processing", "started"} else "transcript_unavailable"
        return "", error_code

    captions_url = str(details.get("captions_source_url") or "").strip()
    parsed = urlparse(captions_url)
    host = (parsed.hostname or "").lower().rstrip(".")
    if (
        parsed.scheme != "https"
        or host != "cdn.loom.com"
        or not parsed.path.startswith("/mediametadata/captions/")
        or loom_id not in parsed.path
    ):
        return "", "captions_url_unavailable"
    return captions_url, ""


def fetch_loom_metadata(url: str) -> dict[str, Any]:
    """
    Fetch rich metadata and spoken transcript for a Loom video URL via Loom oEmbed, VTT subtitles, and stream audio.
    """
    clean_url = url.strip().rstrip(".,;)]")
    out: dict[str, Any] = {
        "type": "link",
        "id": clean_url,
        "filename": "Loom Video",
        "url": clean_url,
        "is_loom": True,
        "is_video": True,
    }

    title = "Loom Video"
    author = "Loom Creator"
    duration = None
    transcript_text = ""
    resolution_error = ""

    # 1. Fetch oEmbed metadata
    oembed_url = f"https://www.loom.com/v1/oembed?url={clean_url}"
    try:
        resp = requests.get(
            oembed_url,
            headers={"User-Agent": "TDO-OS-AI-Assistant/1.0"},
            timeout=10,
        )
        if resp.ok:
            data = resp.json()
            title = data.get("title") or title
            author = data.get("author_name") or author
            duration = data.get("duration")
            out["thumbnail_url"] = data.get("thumbnail_url")
    except Exception:
        pass

    out["title"] = title
    out["filename"] = f"Loom: {title}"[:120]
    out["author"] = author
    if duration:
        out["duration_seconds"] = duration
        out["duration_formatted"] = f"{int(duration) // 60}m {int(duration) % 60}s"

    # 2. Extract Loom ID (hex or alphanumeric)
    loom_id = ""
    for pattern in (
        r"(?:share|embed|video)/([0-9a-fA-F-]{32,36}|[0-9a-zA-Z_-]{20,})",
        r"loom\.com/(?:share|embed|video)/([a-zA-Z0-9_-]+)",
        r"/([0-9a-fA-F]{32})",
    ):
        match = re.search(pattern, clean_url)
        if match:
            loom_id = match.group(1)
            break

    if loom_id:
        # A. Current Loom pages expose a short-lived signed captions URL in
        # window.__APOLLO_STATE__. Resolve it on every attempt so retries get
        # a fresh URL rather than reusing an expired signature.
        try:
            page_resp = requests.get(
                clean_url,
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
                    "Accept": "text/html,application/xhtml+xml",
                },
                timeout=12,
            )
            if page_resp.ok and len(page_resp.content) <= 5 * 1024 * 1024:
                captions_url, apollo_error = _loom_signed_caption_url(page_resp.text, loom_id)
                if captions_url:
                    signed_vtt_resp = requests.get(
                        captions_url,
                        headers={"User-Agent": "Mozilla/5.0", "Accept": "text/vtt,text/plain"},
                        timeout=12,
                        allow_redirects=False,
                    )
                    if (
                        signed_vtt_resp.ok
                        and len(signed_vtt_resp.content) <= 2 * 1024 * 1024
                        and "WEBVTT" in signed_vtt_resp.text
                    ):
                        transcript_text = _clean_loom_vtt(signed_vtt_resp.text)
                    else:
                        resolution_error = "captions_download_failed"
                elif apollo_error:
                    resolution_error = apollo_error
            elif page_resp.status_code in {401, 403, 404}:
                resolution_error = "page_unavailable"
        except requests.Timeout:
            resolution_error = "page_timeout"
        except Exception:
            pass

        # B. Legacy public transcript endpoint retained as a fallback.
        try:
            if not transcript_text:
                vtt_resp = requests.get(
                    f"https://cdn.loom.com/sessions/transcripts/{loom_id}.vtt",
                    headers={"User-Agent": "Mozilla/5.0"},
                    timeout=8,
                )
                if vtt_resp.ok and vtt_resp.text.strip() and "WEBVTT" in vtt_resp.text:
                    transcript_text = _clean_loom_vtt(vtt_resp.text)
        except Exception:
            pass

        # C. Legacy Loom internal transcript API retained as a fallback.
        if not transcript_text:
            try:
                t_resp = requests.get(
                    f"https://www.loom.com/api/campaigns/sessions/{loom_id}/transcription",
                    headers={"User-Agent": "Mozilla/5.0"},
                    timeout=8,
                )
                if t_resp.ok:
                    t_data = t_resp.json()
                    phrases = [
                        item.get("value") or item.get("text")
                        for item in (t_data.get("transcriptions") or t_data.get("phrases") or [])
                        if isinstance(item, dict) and (item.get("value") or item.get("text"))
                    ]
                    if phrases:
                        transcript_text = " ".join(phrases)[:MAX_EXTRACT_CHARS]
            except Exception:
                pass

        # D. If no VTT/API, attempt media stream audio transcription via Groq Whisper
        if not transcript_text and settings.GROQ_API_KEY:
            for stream_url in (
                f"https://cdn.loom.com/sessions/thumbnails/{loom_id}-with-play.mp4",
                f"https://www.loom.com/api/campaigns/sessions/{loom_id}/download",
            ):
                try:
                    media_resp = requests.get(
                        stream_url,
                        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
                        timeout=20,
                        stream=True,
                    )
                    if media_resp.ok and int(media_resp.headers.get("content-length") or 0) > 1000:
                        media_bytes = b""
                        for chunk in media_resp.iter_content(chunk_size=65536):
                            media_bytes += chunk
                            if len(media_bytes) >= 22 * 1024 * 1024:
                                break
                        if media_bytes:
                            transcript_text = transcribe_audio_or_video(media_bytes, f"loom_{loom_id}.mp4", "video/mp4")
                            if transcript_text:
                                break
                except Exception:
                    continue
            if not transcript_text and not resolution_error:
                resolution_error = "transcription_failed"

        if not transcript_text and not resolution_error and not settings.GROQ_API_KEY:
            resolution_error = "transcription_not_configured"

    out["title"] = title
    out["filename"] = f"Loom: {title}"[:120]
    summary_lines = [
        f"# Loom Video: {title}",
        f"**Creator:** {author}",
    ]
    if out.get("duration_formatted"):
        summary_lines.append(f"**Duration:** {out.get('duration_formatted')}")
    summary_lines.append(f"**Loom Link:** {clean_url}")

    if transcript_text:
        summary_lines.append(f"\n## Spoken Audio Transcript:\n{transcript_text}")
        out["note"] = f"Loom video transcript extracted ({len(transcript_text):,} characters) for '{title}'."
        out["transcript_status"] = "ready"
    else:
        summary_lines.append("\nAnalyze the user prompt in the context of this recorded Loom walk-through.")
        loom_errors = {
            "browser_runtime_missing": "The video resolver is not installed on the server.",
            "page_timeout": "The Loom page took too long to load.",
            "page_unavailable": "The Loom recording could not be opened. It may require login or have restricted access.",
            "transcript_processing": "Loom is still processing this recording's transcript. Try again shortly.",
            "transcript_unavailable": "Loom does not expose a public transcript for this recording.",
            "captions_url_unavailable": "Loom did not provide a usable public captions link for this recording.",
            "captions_download_failed": "Loom provided captions, but the signed captions file could not be downloaded. Retry to request a fresh link.",
            "video_stream_not_found": "No public Loom video stream was found.",
            "media_download_failed": "The Loom video stream could not be downloaded.",
            "media_too_large": "This Loom video is too large for automatic transcription.",
            "transcription_not_configured": "Transcription is not configured on the server.",
            "transcription_failed": "No speech was detected, or the transcription provider could not process this Loom recording.",
        }
        out["note"] = loom_errors.get(resolution_error, f"A transcript is not available for '{title}'.")
        out["transcript_status"] = "error"
        out["transcript_error_code"] = resolution_error or "transcript_unavailable"

    out["extracted_text"] = "\n".join(summary_lines)
    return out


# ── AwesomeScreenshot Link Metadata & Video Transcription ────────────────────

def _is_allowed_resolved_media_url(url: str, provider: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower().rstrip(".")
    if parsed.scheme != "https" or not host:
        return False

    if provider == "awesomescreenshot":
        return (
            host == "awevideo.s3.amazonaws.com"
            or host.endswith(".cloudfront.net")
            or host.endswith(".awesomescreenshot.com")
        )
    if provider == "loom":
        return host == "cdn.loom.com" or host.endswith(".loom.com") or host.endswith(".cloudfront.net")
    return False


def _download_remote_media(url: str, provider: str) -> tuple[bytes, str, str]:
    """Download bounded audio/video bytes and return (bytes, mime, error code)."""
    if not _is_allowed_resolved_media_url(url, provider):
        return b"", "", "unsafe_media_url"

    try:
        response = requests.get(
            url,
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
            timeout=40,
            stream=True,
        )
        if not response.ok or not _is_allowed_resolved_media_url(str(response.url), provider):
            return b"", "", "media_download_failed"

        content_length = int(response.headers.get("content-length") or 0)
        if content_length > MAX_REMOTE_MEDIA_BYTES:
            return b"", "", "media_too_large"

        media_bytes = bytearray()
        for chunk in response.iter_content(chunk_size=65536):
            if not chunk:
                continue
            media_bytes.extend(chunk)
            if len(media_bytes) > MAX_REMOTE_MEDIA_BYTES:
                return b"", "", "media_too_large"

        if not media_bytes:
            return b"", "", "empty_media"
        mime = (response.headers.get("content-type") or "video/webm").split(";", 1)[0].strip().lower()
        if not (mime.startswith("audio/") or mime.startswith("video/") or mime == "application/octet-stream"):
            return b"", "", "invalid_media_type"
        return bytes(media_bytes), mime, ""
    except Exception:
        return b"", "", "media_download_failed"


def fetch_awesomescreenshot_metadata(url: str) -> dict[str, Any]:
    """
    Fetch metadata and transcribe video recording for an AwesomeScreenshot URL.
    Extracts the underlying video media stream and runs Whisper audio transcription.
    """
    clean_url = url.strip().rstrip(".,;)]")
    parsed = urlparse(clean_url)
    display_url = parsed._replace(query="", fragment="").geturl()

    video_id_match = re.search(r"/video/([0-9a-zA-Z_-]+)", parsed.path)
    video_id = video_id_match.group(1) if video_id_match else "Recording"

    out: dict[str, Any] = {
        "type": "link",
        "id": clean_url,
        "filename": f"AwesomeScreenshot Video ({video_id})",
        "url": clean_url,
        "is_video": True,
    }

    title = f"AwesomeScreenshot Video #{video_id}"
    video_media_url = ""
    transcript_text = ""
    resolution_error = ""

    # AwesomeScreenshot's public player loads its metadata from this endpoint.
    # Using it directly avoids browser automation and does not require a login.
    share_key = parse_qs(parsed.query).get("key", [""])[0]
    try:
        response = requests.get(
            "https://www.awesomescreenshot.com/api/v1/video/load_video",
            params={"id": video_id, "key": share_key},
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
                "Accept": "application/json",
                "Referer": clean_url,
            },
            timeout=15,
        )
        if response.ok:
            payload = response.json()
            video_data = payload.get("data", {}).get("video", {}) if isinstance(payload, dict) else {}
            if isinstance(video_data, dict):
                title = str(video_data.get("title") or title).strip()
                video_media_url = str(
                    video_data.get("fileWebMURI")
                    or video_data.get("fileMP4URI")
                    or video_data.get("webmOrigURI")
                    or video_data.get("videoURI")
                    or ""
                ).strip()
                out["duration_formatted"] = video_data.get("duration")
                out["duration_seconds"] = video_data.get("durationSecond")
            if video_media_url and not _is_allowed_resolved_media_url(video_media_url, "awesomescreenshot"):
                video_media_url = ""
                resolution_error = "unsafe_media_url"
            elif not video_media_url:
                resolution_error = "video_stream_not_found"
        elif response.status_code in {401, 403, 404}:
            resolution_error = "page_unavailable"
        else:
            resolution_error = "media_metadata_failed"
    except Exception:
        resolution_error = "media_metadata_failed"

    out["title"] = title
    out["filename"] = f"AwesomeScreenshot: {title}"[:120]

    # C. Download the bounded media stream and transcribe its spoken audio.
    if video_media_url:
        if not settings.GROQ_API_KEY:
            resolution_error = "transcription_not_configured"
        else:
            media_bytes, media_mime, download_error = _download_remote_media(
                video_media_url,
                "awesomescreenshot",
            )
            if download_error:
                resolution_error = download_error
            elif media_bytes:
                extension = ".webm" if "webm" in media_mime else ".mp4"
                transcript_text = transcribe_audio_or_video(
                    media_bytes,
                    f"awesome_{video_id}{extension}",
                    media_mime,
                )
                if not transcript_text:
                    resolution_error = "transcription_failed"

    summary_lines = [
        f"# AwesomeScreenshot Video: {title}",
        f"**Host:** AwesomeScreenshot",
        f"**Video ID:** {video_id}",
        f"**Video URL:** {display_url}",
    ]
    if transcript_text:
        summary_lines.append(f"\n## Spoken Audio Transcript:\n{transcript_text}")
        out["note"] = f"AwesomeScreenshot video transcript extracted ({len(transcript_text):,} characters)."
        out["transcript_status"] = "ready"
    else:
        error_messages = {
            "browser_runtime_missing": "The video resolver is not installed on the server.",
            "page_timeout": "The shared video page took too long to load.",
            "page_unavailable": "The shared page could not be opened. It may require login or the share key may have expired.",
            "media_metadata_failed": "The shared video's public metadata could not be loaded.",
            "video_stream_not_found": "No public video stream was found. The recording may require login.",
            "unsafe_media_url": "The resolved video location was rejected by the media security check.",
            "media_download_failed": "The resolved video stream could not be downloaded.",
            "media_too_large": "This video is too large for automatic transcription. Download it and upload a shorter clip.",
            "empty_media": "The shared video stream was empty.",
            "invalid_media_type": "The shared link did not resolve to a supported audio or video file.",
            "transcription_not_configured": "Transcription is not configured on the server.",
            "transcription_failed": "No speech was detected, or the transcription provider could not process this recording.",
        }
        failure_note = error_messages.get(
            resolution_error,
            "The transcript could not be created automatically. Download the WebM/MP4 file and attach it here.",
        )
        summary_lines.append(f"\n## Transcript unavailable\n{failure_note}")
        out["note"] = failure_note
        out["transcript_status"] = "error"
        out["transcript_error_code"] = resolution_error or "transcript_unavailable"

    out["extracted_text"] = "\n".join(summary_lines)
    return out


def extract_spoken_transcript(extracted_text: str) -> str:
    if not extracted_text:
        return ""
    marker = re.search(
        r"##\s*Spoken(?:\s+(?:Audio|Video))?\s+Transcript(?:\s*/\s*Subtitles)?:\s*",
        extracted_text,
        re.I,
    )
    if not marker:
        return ""
    return extracted_text[marker.end():].strip()


def fetch_shared_video_metadata(url: str, *, force_refresh: bool = False) -> dict[str, Any]:
    """Resolve and transcribe a supported public Loom or AwesomeScreenshot share link."""
    clean_url = url.strip().rstrip(".,;)]")
    host = (urlparse(clean_url).hostname or "").lower().rstrip(".")
    if host in {"loom.com", "www.loom.com"}:
        provider = "loom"
    elif host in {"awesomescreenshot.com", "www.awesomescreenshot.com"}:
        provider = "awesomescreenshot"
    else:
        raise ValueError("Only public Loom and AwesomeScreenshot video links are supported.")

    cache_key = hashlib.sha256(clean_url.encode("utf-8")).hexdigest()
    now = time.monotonic()
    if not force_refresh:
        with _shared_video_cache_lock:
            cached = _shared_video_cache.get(cache_key)
            if cached and now - cached[0] < SHARED_VIDEO_CACHE_TTL_SECONDS:
                cached_result = dict(cached[1])
                cached_result["cache_hit"] = True
                return cached_result

    result = fetch_loom_metadata(clean_url) if provider == "loom" else fetch_awesomescreenshot_metadata(clean_url)
    result["provider"] = provider
    result["cache_hit"] = False
    transcript = extract_spoken_transcript(str(result.get("extracted_text") or ""))
    if transcript:
        result["transcript_status"] = "ready"
        with _shared_video_cache_lock:
            _shared_video_cache[cache_key] = (now, dict(result))
    else:
        result.setdefault("transcript_status", "error")
        result.setdefault("transcript_error_code", "transcript_unavailable")
    return result


# ── YouTube Link Metadata & Subtitle Extraction ───────────────────────────────

def fetch_youtube_metadata(url: str) -> dict[str, Any]:
    """
    Fetch metadata and subtitles/transcript for a YouTube video URL.
    """
    clean_url = url.strip().rstrip(".,;)]")
    out: dict[str, Any] = {
        "type": "link",
        "id": clean_url,
        "filename": "YouTube Video",
        "url": clean_url,
        "is_video": True,
    }

    title = "YouTube Video"
    author = "YouTube Creator"
    transcript_text = ""

    oembed_url = f"https://www.youtube.com/oembed?url={clean_url}&format=json"
    try:
        resp = requests.get(oembed_url, timeout=8)
        if resp.ok:
            data = resp.json()
            title = data.get("title") or title
            author = data.get("author_name") or author
            out["thumbnail_url"] = data.get("thumbnail_url")
    except Exception:
        pass

    out["title"] = title
    out["filename"] = f"YouTube: {title}"[:120]
    out["author"] = author

    # Extract YouTube video ID
    yt_match = re.search(r"(?:v=|\/embed\/|youtu\.be\/|\/v\/)([0-9a-zA-Z_-]{11})", clean_url)
    if yt_match:
        yt_id = yt_match.group(1)
        # Attempt to fetch timedtext transcript
        try:
            sub_resp = requests.get(f"https://www.youtube.com/api/timedtext?lang=en&v={yt_id}", timeout=6)
            if sub_resp.ok and "<text" in sub_resp.text:
                soup = BeautifulSoup(sub_resp.text, "html.parser")
                captions = [html.unescape(t.get_text()) for t in soup.find_all("text")]
                if captions:
                    transcript_text = " ".join(captions)[:MAX_EXTRACT_CHARS]
        except Exception:
            pass

    summary_lines = [
        f"# YouTube Video: {title}",
        f"**Channel / Creator:** {author}",
        f"**Video Link:** {clean_url}",
    ]
    if transcript_text:
        summary_lines.append(f"\n## Spoken Video Transcript / Subtitles:\n{transcript_text}")
        out["note"] = f"YouTube transcript extracted ({len(transcript_text):,} characters) for '{title}'."
    else:
        out["note"] = f"YouTube video metadata retrieved for '{title}'."

    out["extracted_text"] = "\n".join(summary_lines)
    return out


# ── Video & Media Descriptors ─────────────────────────────────────────────────

def extract_video_descriptor(path: Path, filename: str, size: int, data: bytes = b"", mime: str = "") -> dict[str, Any]:
    """
    Generate structured media metadata and transcribe spoken audio for audio and video attachments.
    Uses Groq Whisper for transcription.
    """
    suffix = path.suffix.lower().removeprefix(".")
    size_mb = size / (1024 * 1024)
    transcript_text = ""

    lowered_mime = (mime or "").lower()
    is_audio = (
        lowered_mime.startswith("audio/")
        or suffix in {"mp3", "wav", "m4a", "ogg", "flac", "aac", "opus"}
        or "recording" in filename.lower()
    )
    resolved_mime = mime or ("audio/webm" if (suffix == "webm" and is_audio) else f"audio/{suffix}" if is_audio else f"video/{suffix}")

    _can_transcribe = bool(settings.GROQ_API_KEY)
    if _can_transcribe:
        if data:
            transcript_text = transcribe_audio_or_video(data, filename, resolved_mime)
        elif path.exists():
            try:
                transcript_text = transcribe_audio_or_video(path.read_bytes(), filename, resolved_mime)
            except Exception:
                pass

    media_type_label = "Audio Recording" if is_audio else "Video Asset"
    asset_type_label = "audio" if is_audio else "video"

    if transcript_text:
        extracted = (
            f"# Attached {media_type_label}: {filename} ({suffix.upper()}, {size_mb:.1f} MB)\n\n"
            f"## Spoken Audio Transcript:\n{transcript_text}"
        )
        note = f"{media_type_label} transcribed successfully ({len(transcript_text):,} characters)."
    elif not _can_transcribe:
        extracted = f"{media_type_label}: {filename} ({suffix.upper()}, {size_mb:.1f} MB). Analyze the user request referencing this {asset_type_label} asset."
        note = "Transcription is not configured. Add GROQ_API_KEY on the server."
    else:
        extracted = f"{media_type_label}: {filename} ({suffix.upper()}, {size_mb:.1f} MB). Analyze the user request referencing this {asset_type_label} asset."
        note = "No speech was detected, or the transcription provider could not process this recording."

    return {
        "filename": filename,
        "format": suffix.upper(),
        "size_bytes": size,
        "size_formatted": f"{size_mb:.1f} MB",
        "note": note,
        "extracted_text": extracted,
    }


# ── Universal Web Link & Google Docs Fetcher ──────────────────────────────────

def _google_doc_export_url(url: str) -> str | None:
    parsed = urlparse(url)
    host = (parsed.netloc or "").lower()

    # Google Docs/Sheets on docs.google.com
    if "docs.google.com" in host:
        match = re.search(r"/document/d/([^/]+)", parsed.path)
        if match:
            return f"https://docs.google.com/document/d/{match.group(1)}/export?format=txt"
        match = re.search(r"/spreadsheets/d/([^/]+)", parsed.path)
        if match:
            return f"https://docs.google.com/spreadsheets/d/{match.group(1)}/export?format=csv"

    # sheets.google.com short URLs (e.g. https://sheets.google.com/...)
    if "sheets.google.com" in host:
        match = re.search(r"/d/([^/]+)", parsed.path)
        if match:
            sheet_id = match.group(1)
            return f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv"
        # Attempt to use the query param 'id' or redirect as-is
        sheet_id = parse_qs(parsed.query).get("id", [None])[0]
        if sheet_id:
            return f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv"

    # Google Drive file links
    if "drive.google.com" in host:
        file_id = parse_qs(parsed.query).get("id", [None])[0]
        if not file_id:
            match = re.search(r"/file/d/([^/]+)", parsed.path)
            file_id = match.group(1) if match else None
        if file_id:
            return f"https://drive.google.com/uc?export=download&id={file_id}"

    return None


def fetch_web_content(url: str, default_title: str | None = None) -> dict[str, Any]:
    """
    Universal link reader: extracts clean article/doc text, headings, and metadata
    from any public HTTP/HTTPS URL or Google Doc.
    """
    clean_url = url.strip().rstrip(".,;)]")
    parsed = urlparse(clean_url)
    host = (parsed.netloc or "link").lower().removeprefix("www.")

    label = default_title or host or "Attached Web Page"
    out: dict[str, Any] = {
        "type": "link",
        "id": clean_url,
        "filename": label,
        "url": clean_url,
    }

    # If it's a Google Doc/Sheet export
    export_url = _google_doc_export_url(clean_url)
    fetch_url = export_url or clean_url

    try:
        resp = requests.get(
            fetch_url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain,*/*;q=0.8",
            },
            timeout=12,
            allow_redirects=True,
        )
        out["status_code"] = resp.status_code
        content_type = (resp.headers.get("content-type") or "").split(";")[0].lower()
        out["content_type"] = content_type

        if not resp.ok:
            out["note"] = f"Link could not be loaded by the backend (HTTP {resp.status_code}). It may require private authentication."
            return out

        # 1. Plain text, markdown, CSV, JSON
        if content_type.startswith("text/plain") or content_type in {"text/csv", "text/markdown", "application/json"}:
            out["extracted_text"] = decode_bytes(resp.content, MAX_LINK_CHARS)
            out["note"] = "Text contents loaded."
            return out

        # 2. HTML parsing
        if "html" in content_type or not content_type:
            soup = BeautifulSoup(resp.text[:500000], "html.parser")

            # Remove scripts, styles, and non-content elements
            for tag in soup(["script", "style", "nav", "footer", "header", "noscript", "svg"]):
                tag.decompose()

            title = ""
            if soup.title and soup.title.string:
                title = soup.title.string.strip()
            if not title:
                og_title = soup.find("meta", property="og:title")
                if og_title and og_title.get("content"):
                    title = str(og_title["content"]).strip()

            desc = ""
            meta_desc = soup.find("meta", attrs={"name": "description"}) or soup.find("meta", property="og:description")
            if meta_desc and meta_desc.get("content"):
                desc = str(meta_desc["content"]).strip()

            # Extract body text
            body = soup.find("body") or soup
            body_text = body.get_text(separator="\n", strip=True)
            body_text = re.sub(r"\n{3,}", "\n\n", body_text)

            if title:
                out["title"] = title
                out["filename"] = title[:120]
            if desc:
                out["description"] = desc

            formatted_text = []
            if title:
                formatted_text.append(f"# {title}")
            if desc:
                formatted_text.append(f"> {desc}\n")
            if body_text:
                formatted_text.append(body_text[:MAX_LINK_CHARS])

            out["extracted_text"] = "\n\n".join(formatted_text)[:MAX_LINK_CHARS]
            out["note"] = f"Web content extracted from {host} ({len(out['extracted_text']):,} characters)."
            return out

        out["note"] = f"Binary content ({content_type}) at URL; direct text extraction not applicable."
        return out

    except Exception as exc:
        out["note"] = f"Link fetch failed: {str(exc)[:160]}"
        return out
