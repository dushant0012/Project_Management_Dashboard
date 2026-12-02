import pytest
import ai_usage.config as config

@pytest.fixture(autouse=True)
def isolated_secrets(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "BASE_DIR", tmp_path)
    monkeypatch.delenv("VIKTOR_API_KEY", raising=False)
    monkeypatch.delenv("VIKTOR_USD_PER_CREDIT", raising=False)
