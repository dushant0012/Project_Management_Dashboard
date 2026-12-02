"""Generate a fresh OAuth token for Google Merchant Center Content API."""

from pathlib import Path

from google_auth_oauthlib.flow import InstalledAppFlow


SCOPES = ["https://www.googleapis.com/auth/content"]
HERE = Path(__file__).resolve().parent
DEFAULT_CREDENTIALS = HERE.parent / "credentials.json"
DEFAULT_TOKEN = HERE / "token.json"


def main() -> None:
    if not DEFAULT_CREDENTIALS.exists():
        raise FileNotFoundError(f"Missing OAuth client credentials: {DEFAULT_CREDENTIALS}")

    flow = InstalledAppFlow.from_client_secrets_file(str(DEFAULT_CREDENTIALS), SCOPES)
    creds = flow.run_local_server(
        port=0,
        access_type="offline",
        prompt="consent",
    )
    DEFAULT_TOKEN.write_text(creds.to_json(), encoding="utf-8")
    print(f"Saved fresh GMC token to {DEFAULT_TOKEN}")


if __name__ == "__main__":
    main()
