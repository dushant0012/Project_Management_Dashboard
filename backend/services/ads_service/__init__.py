"""services.ads_service — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "Ads dashboard data service \u2014 pulls paid-traffic metrics from GA4 and\nad-attributed order data from Shopify.\n\nSources by metric:\n  - GA4: sessions, conversions, transactions, revenue, channels, geo\n         (filtered to `sessionDefaultChannelGroup` \u2208 paid channels)\n  - Shopify: ad-attributed orders + revenue across all stores\n             (orders whose landing_site UTM medium is paid, e.g. cpc / paid_social)\n  - Mock (still pending): spend / CTR / clicks (Meta + Google Ads APIs)\n\nEvery public function returns a safe default ({}/[]/0) on failure so the\nroute stays responsive even if GA4 / Shopify is mis-configured."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'ads_service.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'fetch_paid_traffic.py',
        'fetch_ad_attributed_orders_by_campaign.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
