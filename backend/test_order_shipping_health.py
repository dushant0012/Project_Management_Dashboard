"""Order Shipping Health: the 24 checks and four board columns run on the example rows the same way as on the sheet."""
import unittest
from unittest.mock import patch
from datetime import datetime, timedelta, timezone

from services.ops_health import order_shipping
from services.ops_health.common import PT, SERIAL_DAY_ZERO, tracker_data


def serial(when: datetime) -> float:
    """A date cell as the sheet returns it with unformatted reads: days since 1899-12-30, in the sheet's own (Pacific) clock."""
    return (when.astimezone(PT).replace(tzinfo=None) - SERIAL_DAY_ZERO).total_seconds() / 86400


def raw_tab(key: str, rows: list[dict]) -> list[list]:
    headers = list(order_shipping.TABS[key].columns)
    return [headers] + [[row.get(header, "") for header in headers] for row in rows]


class OrderShippingHealth(unittest.TestCase):
    def test_problems_example_flags_checks_and_fills_the_board(self):
        page = order_shipping.example("problems")
        self.assertEqual(page["overall"], "RED")
        self.assertEqual(len(page["checks"]), 24)
        self.assertEqual([c["title"] for c in page["columns"]], ["Needs a person", "Bot working on", "Order problems", "Fix the system"])
        self.assertTrue(all(column["cards"] for column in page["columns"]))
        flagged = {c["name"] for c in page["checks"] if c["status"] in ("RED", "YELLOW")}
        self.assertIn("Orders not shipped on time", flagged)
        self.assertIn("Same Slack thread logged twice", flagged)

    def test_good_example_is_green_with_no_problems(self):
        page = order_shipping.example("good")
        self.assertEqual(page["overall"], "OK")
        self.assertEqual(len(page["checks"]), 24)
        self.assertFalse([c for c in page["checks"] if c["status"] in ("RED", "YELLOW")])
        self.assertEqual(next(c for c in page["columns"] if c["key"] == "orders")["cards"], [])

    def test_rows_in_the_sheet_land_in_the_right_columns(self):
        """Rows laid out exactly as the sheet returns them (header row, serial dates) become cards in the board."""
        now = datetime.now(timezone.utc)
        hours_ago = lambda hours: serial(now - timedelta(hours=hours))
        raw = {
            "requests": raw_tab("requests", [
                {"Request ID": "R-1", "Received (PT)": hours_ago(6), "Store / channel": "TDO Retail", "Order #": "100", "Request type": "Cancel order",
                 "What's asked (short)": "Cancel it", "Status": "Waiting on approval", "Last updated (PT)": hours_ago(5), "Order value ($)": 340},
                {"Request ID": "R-2", "Received (PT)": hours_ago(1), "Picked up (PT)": hours_ago(0.9), "Store / channel": "Amazon", "Order #": "113-5", "Request type": "Change address",
                 "Status": "In progress"},
            ]),
            "exceptions": raw_tab("exceptions", [
                {"Exception key": "LATE-1", "Found (PT)": hours_ago(5), "Problem": "Not shipped on time", "Store / channel": "TDO Retail", "Order #": "200",
                 "What's wrong": "Still awaiting shipment", "Status": "Open", "Order value ($)": 160},
            ]),
            "vchecks": raw_tab("vchecks", []),
            "runs": raw_tab("runs", [{"Run time (PT)": hours_ago(0.5), "Routine": "Hourly run", "Errors (Y/N)": "N", "Blocker": "None"}]),
            "ignore": raw_tab("ignore", []),
        }
        settings = [[value] for value in [8.5, 17, 2, 60, 24, 4, 4, 3, 500, 24, 2, 1, 3, 2, 5, 7, 2, 3, "", ""]]
        data = tracker_data(raw, order_shipping.TABS, settings, order_shipping.SETTINGS_ORDER, order_shipping.DEFAULTS, now)
        page = order_shipping.build(data, "SHEETID")
        columns = {column["key"]: column for column in page["columns"]}
        self.assertEqual([c["title"] for c in columns["person"]["cards"]], ["TDO #100"])      # Waiting on approval -> a person
        self.assertEqual([c["title"] for c in columns["bot"]["cards"]], ["Amazon #113-5"])     # In progress -> the bot
        self.assertEqual([c["title"] for c in columns["orders"]["cards"]], ["TDO #200"])       # open exception -> order problems
        self.assertEqual(columns["orders"]["cards"][0]["level"], "RED")                        # "Not shipped on time" is red
        self.assertEqual(columns["orders"]["cards"][0]["facets"]["Store"], "TDO")
        self.assertEqual(page["overall"], "RED")
        for key, tab in (("requests", "R-1"), ("exceptions", "LATE-1")):
            tab_page = order_shipping.build_tab(data, key, "SHEETID")
            cards = [card for column in tab_page["columns"] for card in column["cards"]]
            self.assertEqual(len(tab_page["sheet_heads"]), len(order_shipping.TABS[key].columns))
            self.assertTrue(all(len(card["cells"]) == len(tab_page["sheet_heads"]) for card in cards))
            self.assertTrue(any(tab in card["cells"] for card in cards))


class OrderShippingWrites(unittest.TestCase):
    """Edits and new rows go to the right cells of the sheet (the sheet itself is mocked)."""
    headers = list(order_shipping.TABS["requests"].columns)

    def test_edit_writes_the_cell_under_its_header_and_refuses_a_row_that_moved(self):
        writes = []
        reads = {"'Requests'!1:1": [self.headers], "'Requests'!A5": [["R-000005"]]}
        with patch.object(order_shipping.sheets, "read_sheet", side_effect=lambda sheet_id, rng, **kw: reads[rng]),              patch.object(order_shipping.sheets, "write_sheet", side_effect=lambda sheet_id, rng, values, value_input_option="USER_ENTERED": writes.append((rng, values, value_input_option))):
            order_shipping.edit_cell("SID", "requests", 5, "Status", "Done", "R-000005")
            order_shipping.edit_cell("SID", "requests", 5, "Order value ($)", "1,250.50", "R-000005")
            order_shipping.edit_cell("SID", "requests", 5, "Done (PT)", "2026-11-25 10:30", "R-000005")
            with self.assertRaises(ValueError):                       # the row now holds another request
                order_shipping.edit_cell("SID", "requests", 5, "Status", "Done", "R-000999")
            with self.assertRaises(ValueError):                       # not a column of this tab
                order_shipping.edit_cell("SID", "requests", 5, "Nonsense", "x", "R-000005")
            with self.assertRaises(ValueError):                       # a number column needs a number
                order_shipping.edit_cell("SID", "requests", 5, "Order value ($)", "lots", "R-000005")
        status_col = order_shipping._column_letter(self.headers.index("Status"))
        value_col = order_shipping._column_letter(self.headers.index("Order value ($)"))
        done_col = order_shipping._column_letter(self.headers.index("Done (PT)"))
        self.assertEqual(writes[0], (f"'Requests'!{status_col}5", [["Done"]], "RAW"))              # text is stored as typed, never as a formula
        self.assertEqual(writes[1], (f"'Requests'!{value_col}5", [[1250.5]], "RAW"))              # numbers stay numbers
        self.assertEqual(writes[2], (f"'Requests'!{done_col}5", [["2026-11-25 10:30"]], "USER_ENTERED"))  # dates are real dates

    def test_new_request_row_gets_the_next_id_and_lines_up_with_the_headers(self):
        appended = []
        reads = {"'Requests'!1:1": [self.headers], "'Requests'!A2:A": [["R-000001"], ["R-000007"], ["junk"]]}
        with patch.object(order_shipping.sheets, "read_sheet", side_effect=lambda sheet_id, rng, **kw: reads[rng]),              patch.object(order_shipping.sheets, "append_sheet_rows", side_effect=lambda sheet_id, rng, values, value_input_option="USER_ENTERED", **kw: (appended.append((rng, values)), {"updates": {"updatedRange": "'Requests'!A9:AG9"}})[1]):
            row = order_shipping.add_row("SID", "requests", "Tester")
        self.assertEqual(row, 9)
        values = dict(zip(self.headers, appended[0][1][0]))
        self.assertEqual((values["Request ID"], values["Status"], values["Requested by"], values["Source"]), ("R-000008", "New", "Tester", "Dashboard"))
        self.assertEqual(len(appended[0][1][0]), len(self.headers))


    def test_a_blank_row_typed_into_keeps_the_values_and_never_runs_a_formula(self):
        appended = []
        reads = {"'Requests'!1:1": [self.headers], "'Requests'!A2:A": []}
        with patch.object(order_shipping.sheets, "read_sheet", side_effect=lambda sheet_id, rng, **kw: reads[rng]),              patch.object(order_shipping.sheets, "append_sheet_rows", side_effect=lambda sheet_id, rng, values, value_input_option="USER_ENTERED", **kw: (appended.append(values), {})[1]):
            order_shipping.add_row("SID", "requests", "Tester", {"Order #": " 12345 ", "Request type": "=IMPORTXML(\"x\")", "Nonsense": "ignored", "Status": "In progress"})
        values = dict(zip(self.headers, appended[0][0]))
        self.assertEqual((values["Order #"], values["Status"], values["Request ID"]), ("12345", "In progress", "R-000001"))
        self.assertTrue(values["Request type"].startswith("'="))   # kept as text
        self.assertNotIn("Nonsense", values)


if __name__ == "__main__":
    unittest.main()
