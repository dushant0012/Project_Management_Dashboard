import os
from dataclasses import dataclass, field
from pathlib import Path
from decimal import Decimal

from dotenv import dotenv_values

PACKAGE_DIR = Path(__file__).resolve().parent
BASE_DIR = Path(os.getenv("AI_USAGE_HOME", str(PACKAGE_DIR.parent / "private" / "ai_usage")))


def local_path(value: str) -> Path:
    path = Path(value).expanduser()
    return path if path.is_absolute() else BASE_DIR / path


@dataclass
class Settings:
    credentials: Path
    sheets_config: Path
    data_dir: Path
    refresh_seconds: int = 300
    timezone: str = "Asia/Kolkata"
    viktor_api_key: str = field(default="", repr=False)
    viktor_api_period: str = "last_30_days"
    viktor_usd_per_credit: Decimal = Decimal("0.0025")
    slack_name_map: Path | None = None

    def viktor_rate(self):
        value = (dotenv_values(BASE_DIR / "secrets" / ".env").get("VIKTOR_USD_PER_CREDIT")
                 or os.getenv("VIKTOR_USD_PER_CREDIT")
                 or dotenv_values(BASE_DIR / ".env").get("VIKTOR_USD_PER_CREDIT")
                 or self.viktor_usd_per_credit)
        rate = Decimal(str(value))
        if not rate.is_finite() or rate <= 0:
            raise ValueError("VIKTOR_USD_PER_CREDIT must be a positive decimal")
        return rate

    def viktor_key(self):
        # Read the local file on refresh so a newly added key needs no restart.
        return (self.viktor_api_key or os.getenv("VIKTOR_API_KEY")
                or dotenv_values(BASE_DIR / "secrets" / ".env").get("VIKTOR_API_KEY")
                or dotenv_values(BASE_DIR / ".env").get("VIKTOR_API_KEY") or "")

    @classmethod
    def from_env(cls):
        return cls(
            credentials=local_path(os.getenv("AI_USAGE_GOOGLE_CREDENTIALS", "secrets/service-account.json")),
            sheets_config=local_path(os.getenv("AI_USAGE_SHEETS_CONFIG", str(PACKAGE_DIR / "config" / "sheets.json"))),
            data_dir=local_path(os.getenv("AI_USAGE_DATA_DIR", "data")),
            refresh_seconds=max(30, int(os.getenv("SHEETS_REFRESH_SECONDS", "300"))),
            timezone=os.getenv("APP_TIMEZONE", "Asia/Kolkata"),
            viktor_api_period=os.getenv("VIKTOR_API_PERIOD", "last_30_days"),
            slack_name_map=local_path(os.environ["SLACK_ID_NAME_MAP_PATH"]) if os.getenv("SLACK_ID_NAME_MAP_PATH") else None,
        )

