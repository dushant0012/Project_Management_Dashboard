"""routes.work_orders — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "Work Orders routes \u00c3\u00a2\u00e2\u201a\u00ac\u00e2\u20ac\u009d task management, file attachments, and activity logs.\n\nWork Orders routes \u00e2\u20ac\u201d task management, file attachments, and activity logs.\n\n\n**OPERATIONAL NOTES FOR PRODUCTION:**\n- **Attachments Backup**: The `/backend/uploads/` directory is local to the server and not automatically backed up with the SQLite database. If the VPS is wiped, attachments are gone. A weekly `rsync` or remote object storage (like S3) is recommended for production.\n- **Activity Polling**: The 30-second polling on the frontend activity log means every open detail panel fires a request every 30 seconds. If multiple admins are using the dashboard simultaneously with panels open, that adds up. Not a problem at current scale, but worth knowing if unexpected backend load occurs."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'work_orders.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'list_work_orders.py',
        'get_work_order.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
