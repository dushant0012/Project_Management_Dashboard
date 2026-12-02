"""services.viktor.vendor_coverage — split into ordered parts that share this module's namespace.

Existing imports keep working. The parts are loaded in order, and path
lookups still use the original module file location.
"""
__doc__ = "Canonical Vendor Coverage intake, work, and Shopify verification service."


def _load_package_parts():
    from pathlib import Path
    package_globals = globals()
    package_dir = Path(__file__).resolve().parent
    legacy_file = package_dir.parent / 'vendor_coverage.py'
    package_globals["__file__"] = str(legacy_file)
    for part_name in (
        'vendor_coverage_intake.py',
        'commit_verified_file.py',
        'rollup_verification_status.py',
        'update_vendor_settings.py',
    ):
        part_path = package_dir / part_name
        code = compile(part_path.read_text(encoding="utf-8"), str(part_path), "exec")
        exec(code, package_globals)


_load_package_parts()
del _load_package_parts
