"""services.customer_master_service — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "W List customer snapshots stored in app.db.customer_master.\n\nWDO/KOS/IA: Shopify customer directory and verified order histories.\nTDO: the existing curated membership, refreshed from matching Shopify customers.\nFAIRE: customers represented in the Faire order feed.\nManual profile overrides and notes are owned by the dashboard, never the importer."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'customer_master_service.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'shopify_customer_store_key.py',
        'repair_backfilled_aggregates.py',
        'fetch_faire_customers.py',
        'sync_customer_master_api_stores.py',
        'rebuild_phone_index.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
