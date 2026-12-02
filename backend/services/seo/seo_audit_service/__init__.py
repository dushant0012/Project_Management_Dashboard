"""services.seo.seo_audit_service — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "SEO Audit Service \u2014 crawls store pages, analyzes on-page SEO, detects issues,\nscores AI-readability via OpenAI, and detects duplicate content.\n\nData flow:\n  1. Fetch sitemap.xml \u2192 get all site URLs (products, collections, pages, blogs)\n  2. Compare against seo_audit_known_urls table \u2192 identify NEW URLs only\n  3. Crawl new URLs \u2192 check status code, parse HTML\n  4. Analyze meta tags, headers, alt text, canonical, hreflang\n  5. Score body content via OpenAI for AI-readability\n  6. Detect duplicate content clusters across crawled pages\n  7. Store results in seo_audit_* tables + update known_urls"


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'seo_audit_service.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'crawl_and_analyze_pages.py',
        'run_audit.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
