"""Code-owned dashboard metadata, shared with the frontend build.

Database rows only override availability; they never introduce routes or code.
"""
import json
import re
from pathlib import Path


CATALOG_PATH = Path(__file__).with_suffix(".json")
CATALOG = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
FRONTEND_PAGES = Path(__file__).resolve().parent.parent / "frontend" / "src" / "pages"


def get_catalog() -> dict:
    global CATALOG
    try:
        CATALOG = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    except Exception:
        pass
    return CATALOG


def features_by_section(dashboards: list[dict]) -> dict[str, list[dict]]:
    """Collect declared features once per canonical permission section."""
    sections: dict[str, dict[str, dict]] = {}
    for dashboard in dashboards:
        section = dashboard.get("section")
        for feature in dashboard.get("features", []):
            sections.setdefault(section, {})[feature["key"]] = feature
    return {section: list(features.values()) for section, features in sections.items()}


def validate_dashboard_features(dashboards: list[dict]) -> dict[str, list[dict]]:
    """Reject ambiguous declarations before exposing or enforcing permissions."""
    shared: dict[tuple[str, str], dict] = {}
    for dashboard in dashboards:
        features = dashboard.get("features", [])
        if not isinstance(features, list):
            raise ValueError("Dashboard features must be a list")
        if features and not dashboard.get("section"):
            raise ValueError("Dashboard features require a canonical permission section")
        seen = set()
        for feature in features:
            if not isinstance(feature, dict) or set(feature) - {"key", "label", "kind", "access", "parent_key", "default"}:
                raise ValueError("Invalid dashboard feature metadata")
            key = feature.get("key")
            if not isinstance(key, str) or not re.fullmatch(r"can_feature_[a-z][a-z0-9_]*", key):
                raise ValueError("Dashboard feature keys must use can_feature_<name>")
            if key in seen:
                raise ValueError(f"Duplicate dashboard feature: {key}")
            seen.add(key)
            if not isinstance(feature.get("label"), str) or not feature["label"].strip():
                raise ValueError(f"Dashboard feature needs a label: {key}")
            # "default": "off" keeps a newly added feature from being auto-granted (admin-only tools).
            if feature.get("default", "on") not in {"on", "off"}:
                raise ValueError(f"Dashboard feature default must be 'on' or 'off': {key}")
            if feature.get("kind") not in {"tab", "modal", "action"} or feature.get("access") not in {"view", "edit"}:
                raise ValueError(f"Invalid dashboard feature kind or access: {key}")
            if "parent_key" in feature and not isinstance(feature["parent_key"], str):
                raise ValueError(f"Invalid dashboard feature parent: {key}")
            identity = (dashboard["section"], key)
            if identity in shared and shared[identity] != feature:
                raise ValueError(f"Incompatible shared dashboard feature: {key}")
            shared[identity] = feature
    result = features_by_section(dashboards)
    for features in result.values():
        definitions = {feature["key"]: feature for feature in features}
        for feature in features:
            current, ancestors = feature, {feature["key"]}
            while current.get("parent_key"):
                parent_key = current["parent_key"]
                if parent_key not in definitions:
                    raise ValueError(f"Unknown feature parent: {parent_key}")
                if parent_key in ancestors:
                    raise ValueError(f"Cyclic feature dependency: {parent_key}")
                ancestors.add(parent_key)
                current = definitions[parent_key]
                if feature["access"] == "view" and current["access"] == "edit":
                    raise ValueError("A view feature cannot depend on an edit feature")
    return result


def resolved_dashboard_routes(dashboards: list[dict]) -> list[dict]:
    """Keep aliases only when their complete redirect chain reaches a page."""
    resolved = {row["path"] for row in dashboards if not row.get("redirect")}
    pending = [row for row in dashboards if row.get("redirect")]
    while pending:
        ready = {row["path"] for row in pending if row["redirect"].split("?")[0] in resolved}
        if not ready:
            break
        resolved.update(ready)
        pending = [row for row in pending if row["path"] not in ready]
    return [row for row in dashboards if row["path"] in resolved]


def validate_dashboard_tabs(dashboards: list[dict]) -> None:
    """Tabs are code-owned: a key, a label and an optional always-on flag."""
    for dashboard in dashboards:
        tabs = dashboard.get("tabs", [])
        if not isinstance(tabs, list):
            raise ValueError("Dashboard tabs must be a list")
        seen = set()
        for tab in tabs:
            if not isinstance(tab, dict) or set(tab) - {"key", "label", "locked"}:
                raise ValueError(f"Invalid tab metadata in {dashboard['id']}")
            key = tab.get("key")
            if not isinstance(key, str) or not re.fullmatch(r"[a-z][a-z0-9_]*", key) or key in seen:
                raise ValueError(f"Invalid or duplicate tab key in {dashboard['id']}: {key}")
            seen.add(key)
            if not isinstance(tab.get("label"), str) or not tab["label"].strip():
                raise ValueError(f"Tab needs a label: {dashboard['id']}.{key}")
            if "locked" in tab and not isinstance(tab["locked"], bool):
                raise ValueError(f"Tab locked flag must be boolean: {dashboard['id']}.{key}")


def installed_dashboards() -> list[dict]:
    """A removed module disappears when deployed with the frontend sources.

Standalone backend deployments may not ship sources; their bundled catalogue
is authoritative and the frontend independently verifies its installed modules.
    """
    has_sources = FRONTEND_PAGES.is_dir()
    rows = [
        row for row in get_catalog()["dashboards"]
        if not has_sources or not row.get("component")
        or (FRONTEND_PAGES / f"{row['component']}.tsx").is_file()
    ]
    return resolved_dashboard_routes(rows)


def available_capabilities(dashboards: list[dict]) -> list[dict]:
    owners = {section for row in dashboards for section in (row.get("section"), *row.get("access_sections", [])) if section}
    return [row for row in get_catalog()["capabilities"] if owners.intersection(row["owner_sections"])]


def permission_sections(dashboards: list[dict]) -> tuple[str, ...]:
    sections = dict.fromkeys(
        section
        for row in dashboards if not row.get("admin_only")
        for section in (row.get("section"), *row.get("access_sections", []))
        if section
    )
    sections.update(dict.fromkeys(row["section"] for row in available_capabilities(dashboards)))
    return tuple(sections)


# Static defaults are used only when creating users/migrating legacy grants.
# Request-time administration uses the installed, nonremoved catalogue instead.
DASHBOARD_FEATURES = validate_dashboard_features(CATALOG["dashboards"])
validate_dashboard_tabs(CATALOG["dashboards"])
DASHBOARD_SECTIONS = permission_sections(installed_dashboards())
