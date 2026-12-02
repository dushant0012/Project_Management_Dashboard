"""services.ads.meta_ads_service — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "Implementation of services.ads.meta_ads_service."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'meta_ads_service.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'meta_graph_client.py',
        'get_campaign_issues.py',
        'get_audit.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
