"""routes.merchandising.template_sheet — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "Implementation of routes.merchandising.template_sheet."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'template_sheet.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'update_template_sheet_cells.py',
        'update_named_template_sheet_cell.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
