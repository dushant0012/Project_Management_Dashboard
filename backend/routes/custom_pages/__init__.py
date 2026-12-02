"""routes.custom_pages

This directory is what Python imports for ``routes.custom_pages``. The route
implementations live in the sibling ``custom_pages.py``, which is the file
later edits update. Loading that file here is what makes those edits run.
"""


def _load_legacy_module():
    from pathlib import Path
    package_globals = globals()
    legacy_file = Path(__file__).resolve().parent.parent / "custom_pages.py"
    package_globals["__file__"] = str(legacy_file)
    code = compile(legacy_file.read_text(encoding="utf-8"), str(legacy_file), "exec")
    exec(code, package_globals)


_load_legacy_module()
del _load_legacy_module
