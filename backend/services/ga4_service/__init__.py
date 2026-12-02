"""services.ga4_service — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "GA4 pageview service \u00c3\u00a2\u00e2\u201a\u00ac\u00e2\u20ac\u009d fetches daily pageviews for product URLs.\n\nAuth priority:\n  1. token.json / GOOGLE_GA4_TOKEN_JSON (OAuth2 user credentials \u00c3\u00a2\u00e2\u201a\u00ac\u00e2\u20ac\u009d auto-refreshes when expired)\n  2. service_account.json (service account \u00c3\u00a2\u00e2\u201a\u00ac\u00e2\u20ac\u009d never expires)\n\nThe GA4 client + credentials are cached in memory.  On every call the code\nchecks whether the OAuth2 access-token is about to expire (< 5 min left)\nand transparently refreshes it, saving the new token back to disk so it\nsurvives server restarts."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'ga4_service.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'fetch_product_pageviews.py',
        'fetch_top_organic_landing_pages.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
