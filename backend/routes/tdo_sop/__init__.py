"""routes.tdo_sop — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "TDO SOP \u00e2\u20ac\u201d Responsibility Tracker dashboard.\n\nReads the \"TDO Responsibility Tracker\" Google Sheet and serves it with\nrole-based department filtering.  Admins can also write cell updates\nback to the sheet (day-column checkboxes, notes, etc.)."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'tdo_sop.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'responsibility_tracker.py',
        'reconcile_hourly_today_locked.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
