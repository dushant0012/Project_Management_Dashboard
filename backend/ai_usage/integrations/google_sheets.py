from pathlib import Path
from urllib.parse import quote

from google.auth.exceptions import GoogleAuthError, TransportError
from google.auth.transport.requests import AuthorizedSession
from google.oauth2 import service_account
from requests import RequestException

from ai_usage.models import SourceConfig

SCOPES = ["https://www.googleapis.com/auth/spreadsheets.readonly"]
API = "https://sheets.googleapis.com/v4/spreadsheets"


class SheetReadError(Exception):
    def __init__(self, status: str, message: str):
        self.status = status
        super().__init__(message)


class GoogleSheetsReader:
    """Read-only service-account client. Resolves the exact tab by gid."""

    def __init__(self, credentials_path: Path):
        self.credentials_path = credentials_path

    @staticmethod
    def _json(response):
        if response.status_code == 403:
            raise SheetReadError("access_denied", "Share this spreadsheet with the service-account email as Viewer and enable the Google Sheets API.")
        if response.status_code == 404:
            raise SheetReadError("not_found", "Spreadsheet not found or not shared with this service account.")
        if response.status_code == 429:
            raise SheetReadError("rate_limited", "Google Sheets rate limit reached. Try again later.")
        if response.status_code != 200:
            raise SheetReadError("read_error", f"Google Sheets returned HTTP {response.status_code}.")
        return response.json()

    def read(self, source: SourceConfig):
        if not self.credentials_path.is_file():
            raise SheetReadError("credentials_missing", "Add the service-account JSON to backend/secrets/google-service-account.json.")
        try:
            credentials = service_account.Credentials.from_service_account_file(str(self.credentials_path), scopes=SCOPES)
            with AuthorizedSession(credentials) as session:
                metadata = self._json(session.get(
                    f"{API}/{source.spreadsheet_id}",
                    params={"fields": "sheets(properties(sheetId,title))"}, timeout=30,
                ))
                tab = next((s["properties"] for s in metadata.get("sheets", []) if s["properties"]["sheetId"] == source.sheet_gid), None)
                if tab is None:
                    raise SheetReadError("tab_not_found", f"Tab gid {source.sheet_gid} was not found in this spreadsheet.")
                # Whole quoted tab range: preserve spaces and apostrophes in tab names.
                sheet_range = "'" + tab["title"].replace("'", "''") + "'"
                data = self._json(session.get(
                    f"{API}/{source.spreadsheet_id}/values/{quote(sheet_range, safe='')}",
                    params={"valueRenderOption": "UNFORMATTED_VALUE", "dateTimeRenderOption": "SERIAL_NUMBER"}, timeout=30,
                ))
                values = data.get("values", [])
                if len(values) > 50000:
                    raise SheetReadError("read_error", "This tab exceeds the first-stage 50,000-row limit. Narrow the source before syncing; no partial total was imported.")
                return tab["title"], values
        except SheetReadError:
            raise
        except TransportError:
            raise SheetReadError("network_error", "Could not reach Google's authentication service. Check network access and try again.") from None
        except (ValueError, KeyError, OSError, GoogleAuthError):
            raise SheetReadError("credentials_invalid", "The service-account JSON could not authenticate. Check the file and account access.") from None
        except RequestException:
            raise SheetReadError("network_error", "Could not reach Google Sheets. Check the network and try again.") from None

