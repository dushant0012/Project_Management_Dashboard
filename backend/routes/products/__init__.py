"""routes.products

Product routes live in the feature files listed below. They are one module:
a name defined in an earlier file is available in the later files, and every
name stays on ``routes.products`` so existing imports keep working.
"""

from pathlib import Path

_FEATURE_FILES = (
    "common.py",
    "tab_approvals.py",
    "gmc.py",
    "sync_routes.py",
    "store_inventory.py",
    "faire.py",
    "listing_checks.py",
    "tags.py",
    "catalog.py",
    "product_views.py",
    "notes.py",
    "internal_tags.py",
    "search.py",
    "todos.py",
    "shopify_push.py",
    "google_label_rules.py",
    "product_sync.py",
    "webhooks.py",
)


def _load_features() -> None:
    package_globals = globals()
    feature_dir = Path(__file__).resolve().parent
    package_file = package_globals["__file__"]
    for name in _FEATURE_FILES:
        path = feature_dir / name
        package_globals["__file__"] = str(path)
        code = compile(path.read_text(encoding="utf-8"), str(path), "exec")
        exec(code, package_globals)
    package_globals["__file__"] = package_file


_load_features()
del _load_features
