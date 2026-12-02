"""Read-only Viktor usage endpoints. The credential never leaves this module."""
import requests

from ai_usage.integrations.google_sheets import SheetReadError

API_BASE = "https://api.viktor.com/api/public/v1"
PERIODS = {"today", "last_7_days", "last_30_days", "this_month", "last_month", "current_billing_period", "previous_billing_period"}


class ViktorAPIReader:
    def __init__(self, settings, session_factory=requests.Session):
        self.settings = settings
        self.session_factory = session_factory

    @staticmethod
    def response_json(response):
        if response.status_code == 401:
            raise SheetReadError("api_key_invalid", "Viktor rejected the API key. Check VIKTOR_API_KEY in the backend secret environment file.")
        if response.status_code == 403:
            # Only inspect stable error codes; never echo upstream bodies or secrets.
            try:
                detail = response.json().get("detail", {})
                code = detail.get("error") if isinstance(detail, dict) else None
            except ValueError:
                code = None
            message = "Viktor usage requires usage:read scope and a team key or a personal key owned by a workspace admin."
            if code == "admin_role_required":
                message = "This personal key's owner must be a Viktor workspace admin to read workspace usage."
            raise SheetReadError("access_denied", message)
        if response.status_code == 429:
            raise SheetReadError("rate_limited", "Viktor's usage rate limit was reached. Wait before refreshing again.")
        if response.status_code != 200:
            raise SheetReadError("read_error", f"Viktor usage returned HTTP {response.status_code}.")
        try:
            payload = response.json()
        except ValueError:
            raise SheetReadError("schema_error", "Viktor returned an unreadable usage response.") from None
        if not isinstance(payload, dict):
            raise SheetReadError("schema_error", "Viktor returned an unexpected usage response shape.")
        return payload

    def fetch(self, source, start=None, end=None):
        key = self.settings.viktor_key().strip()
        if not key:
            raise SheetReadError("api_key_missing", "Add VIKTOR_API_KEY to backend/secrets/.env or backend/.env, then refresh. The key needs usage:read access.")
        params = {"timezone": source.timezone}
        if start is not None and end is not None:
            params.update(start_time=start.isoformat(), end_time=end.isoformat())
        else:
            period = self.settings.viktor_api_period
            if period not in PERIODS:
                raise SheetReadError("configuration_error", "Choose a documented VIKTOR_API_PERIOD in backend/.env.")
            params["period"] = period
        try:
            with self.session_factory() as session:
                session.headers.update({"Authorization": f"Bearer {key}", "Accept": "application/json"})
                summary = self.response_json(session.get(API_BASE + "/usage/summary", params=params, timeout=30, allow_redirects=False))
                daily = self.response_json(session.get(API_BASE + "/usage/daily", params=params, timeout=30, allow_redirects=False))
                return summary, daily
        except SheetReadError:
            raise
        except requests.RequestException:
            raise SheetReadError("network_error", "Could not reach Viktor's usage API. Check the network and try again.") from None
