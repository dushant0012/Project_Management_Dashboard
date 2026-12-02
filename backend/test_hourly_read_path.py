"""Hourly reads keep reconciliation live without downloading history twice."""
import ast
from contextlib import nullcontext
from pathlib import Path
from types import ModuleType
from unittest import TestCase, main
from unittest.mock import patch


class HourlyReadPathTest(TestCase):
    def test_canonical_roster_preserves_content_without_another_read(self):
        source = Path(__file__).parent / "routes/tdo_sop/reconcile_hourly_today_locked.py"
        tree = ast.parse(source.read_text(encoding="utf-8"))
        function = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_reconcile_hourly_today_locked")
        headers = ["Employee"] + ["Slot"] * 11 + ["Date", "Employee ID"]
        snapshot = [headers, ["Prerna", "Saved work"] + [""] * 10 + ["2026-11-24", "1"]]
        def unexpected(*args, **kwargs):
            self.fail("A canonical roster must not trigger another Sheets request")
        sheets = ModuleType("services.sheets")
        for name in ("append_sheet_rows", "batch_update", "get_sheet_id_by_title", "read_sheet", "write_sheet"):
            setattr(sheets, name, unexpected)
        namespace = {"_validate_hourly_headers": lambda raw: self.assertEqual(raw[0], headers),
                     "_get_active_hourly_staff": lambda: [(1, "Prerna")], "HOURLY_ALLOWED_EMPLOYEES": {"prerna"},
                     "HOURLY_HEADERS": headers, "HOURLY_COL_WORK_DATE": 12, "HOURLY_COL_EMPLOYEE_ID": 13,
                     "HOURLY_PUBLIC_COLUMN_COUNT": 12}
        exec(compile(ast.Module(body=[function], type_ignores=[]), str(source), "exec"), namespace)
        with patch.dict("sys.modules", {"services.sheets": sheets}):
            result = namespace["_reconcile_hourly_today_locked"]("2026-11-24", snapshot)
        self.assertIs(result, snapshot)
        self.assertEqual(result[1][1], "Saved work")

    def test_live_validation_reads_once_without_using_stale_cache(self):
        source = Path(__file__).parent / "routes/tdo_sop/responsibility_tracker.py"
        tree = ast.parse(source.read_text(encoding="utf-8"))
        function = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_ensure_hourly_tab_locked")
        function.returns = None
        for arg in function.args.args:
            arg.annotation = None
        calls = []
        headers = ["Employee", "Slot", "Date", "Employee ID"]
        snapshot = [headers, ["Prerna", "Saved work", "2026-11-24", "1"]]
        sheets = ModuleType("services.sheets")
        sheets.get_sheet_titles = lambda _: ["Hourly"]
        sheets.get_sheet_id_by_title = lambda *_: 1
        sheets.read_sheet = lambda *args: (calls.append(("live", args)), snapshot)[1]
        sheets.read_sheet_cached = lambda *args, **kwargs: (calls.append(("cached", args)), snapshot)[1]
        def unexpected(*args, **kwargs):
            self.fail("An existing valid sheet must not be changed")
        sheets.write_sheet = sheets.add_sheet_tab = unexpected
        namespace = {"SPREADSHEET_ID": "fixture", "HOURLY_SHEET_TAB": "Hourly", "HOURLY_RANGE": "'Hourly'!A:N",
                     "HOURLY_HEADER_RANGE": "'Hourly'!A1:N1", "HOURLY_HEADERS": headers, "_hourly_formatted_sheet_ids": {1},
                     "_validate_hourly_headers": lambda raw: self.assertEqual(raw[0], headers), "_format_hourly_tab": unexpected}
        exec(compile(ast.Module(body=[function], type_ignores=[]), str(source), "exec"), namespace)
        with patch.dict("sys.modules", {"services.sheets": sheets}):
            self.assertEqual(namespace["_ensure_hourly_tab_locked"](live_read=True), (1, snapshot))
            self.assertEqual(calls, [("live", ("fixture", "'Hourly'!A:N"))])
            calls.clear()
            namespace["_ensure_hourly_tab_locked"](load_full_history=False)
            self.assertEqual(calls, [("cached", ("fixture", "'Hourly'!A1:N1"))])

    def test_today_reuses_live_snapshot_and_history_uses_cache(self):
        source = Path(__file__).parent / "routes/tdo_sop/reconcile_hourly_today_locked.py"
        tree = ast.parse(source.read_text(encoding="utf-8"))
        function = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "get_hourly_sheet")
        function.decorator_list = []
        function.args.defaults = []
        for arg in function.args.args:
            arg.annotation = None
        calls = []
        headers = ["Employee"] + ["Slot"] * 11 + ["Date", "Employee ID"]
        raw = [headers, ["Prerna", "Saved work"] + [""] * 10 + ["2026-11-24", "1"]]
        def ensure(**kwargs):
            calls.append(("ensure", kwargs))
            return 1, raw
        def reconcile(date, snapshot):
            self.assertIs(snapshot, raw)
            calls.append(("reconcile", date))
            return raw
        namespace = {
            "_resolve_hourly_date": lambda date: (date, "2026-11-24"),
            "_hourly_sync_lock": nullcontext(), "_ensure_hourly_tab_locked": ensure,
            "_reconcile_hourly_today_locked": reconcile,
            "_hourly_user_is_active": lambda user: True,
            "_parse_hourly_employee_id": lambda value: int(value) if value else None,
            "_hourly_employee_allowed": lambda name: True,
            "_hourly_roster_order": lambda name: 0,
            "_get_active_hourly_staff": lambda: [(1, "Prerna")],
            "HOURLY_HEADERS": headers, "HOURLY_COL_WORK_DATE": 12,
            "HOURLY_COL_EMPLOYEE_ID": 13, "HOURLY_PUBLIC_COLUMN_COUNT": 12,
            "SPREADSHEET_ID": "fixture", "HOURLY_SHEET_TAB": "Hourly",
        }
        exec(compile(ast.Module(body=[function], type_ignores=[]), str(source), "exec"), namespace)
        for day, refresh in [("2026-11-24", False), ("2026-11-24", True), ("2026-11-23", False)]:
            calls.clear()
            result = namespace["get_hourly_sheet"](day, refresh, {"id": 1, "role": "admin"})
            self.assertEqual(calls[0], ("ensure", {"force_refresh": refresh, "live_read": day == "2026-11-24"}))
            if day == "2026-11-24":
                self.assertEqual(calls[1:], [("reconcile", day)])
                self.assertEqual(result["rows"][0]["values"][1], "Saved work")
                self.assertTrue(result["rows"][0]["can_edit"])
            else:
                self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    main()
