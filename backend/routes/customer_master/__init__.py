"""routes.customer_master — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "customer_master.py \u2014 Customer Master routes\n\nGET  /api/customer-master          list + filter + stats\nPOST /api/customer-master/sync     trigger sync (background)\nGET  /api/customer-master/stream   SSE sync with live progress\nGET  /api/customer-master/stores   distinct store list"


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'customer_master.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'require_wlist_leads.py',
        'refund_reason_text.py',
        'record_work.py',
        'list_countries.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
