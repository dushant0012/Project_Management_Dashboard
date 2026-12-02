"""services.shopify_service — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "Shopify Admin API service \u00e2\u20ac\u201d uses store_credentials from DB.\nIncludes token refresh, product fetch, variant sync, order queries."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'shopify_service.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'get_store_credentials.py',
        'fetch_style_revenue_for_store.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
