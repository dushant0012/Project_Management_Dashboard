import json
import sqlite3
import unittest

import routes.viktor.listing_queue.router as queue
from routes.viktor.listing_queue.router import _catalog_row_out
from services.viktor.listing_queue.agent import _merge_missing_style, normalize_completion


class ListingQueueCatalogOutputTest(unittest.TestCase):
    def test_official_resolution_only_fills_missing_reviewed_values(self):
        current = {
            "style_id": "style-1", "brand": "Reviewed brand", "style_number": "S-1",
            "title": None, "materials": None, "description": "Reviewed description",
            "measurements": None, "unit_cost": None, "vendor_retail": None,
            "approved_price": "99.00", "currency": "USD", "target_store": "tdo",
            "missing_fields": ["title", "materials", "unit_cost", "vendor_retail", "color", "images"],
            "provenance": {"source_ids": ["sheet"]},
            "variants": [{
                "variant_id": "variant-1", "sku": "SKU-1", "color": None, "size": "4",
                "provenance": {"source_ids": ["sheet"]},
            }],
            "images": [],
        }
        resolved = {
            **current, "brand": "Changed brand", "style_number": "CHANGED",
            "title": "Official title", "materials": "Satin", "description": "Changed",
            "unit_cost": "1.00", "vendor_retail": "250.00", "approved_price": "2.00",
            "provenance": {"source_ids": ["official"]},
            "variants": [{
                "variant_id": "variant-1", "sku": "CHANGED", "color": "Royal", "size": "6",
                "provenance": {"source_ids": ["official"]},
            }],
            "images": [{"image_id": "image-1", "variant_id": "variant-1", "source_id": "official"}],
            "missing_fields": [],
        }

        merged = _merge_missing_style(current, resolved)

        self.assertEqual(merged["title"], "Official title")
        self.assertEqual(merged["materials"], "Satin")
        self.assertEqual(merged["vendor_retail"], "250.00")
        self.assertEqual(merged["brand"], "Reviewed brand")
        self.assertEqual(merged["style_number"], "S-1")
        self.assertEqual(merged["description"], "Reviewed description")
        self.assertIsNone(merged["unit_cost"])
        self.assertEqual(merged["approved_price"], "99.00")
        self.assertEqual(merged["variants"][0]["sku"], "SKU-1")
        self.assertEqual(merged["variants"][0]["color"], "Royal")
        self.assertEqual(merged["variants"][0]["size"], "4")
        self.assertEqual(merged["missing_fields"], ["unit_cost"])

    def test_compatible_response_preserves_per_call_tokens(self):
        result = normalize_completion(
            {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {"outcome": "completed", "summary": "Listing updated"}
                            )
                        }
                    }
                ],
                "usage": {"prompt_tokens": 120, "completion_tokens": 30},
            }
        )

        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["input_tokens"], 120)
        self.assertEqual(result["output_tokens"], 30)
        self.assertTrue(result["usage_reported"])

    def test_top_level_json_string_is_preserved(self):
        result = normalize_completion({
            "json": json.dumps({"outcome": "completed", "summary": "Checked"}),
        })

        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["result_json"]["summary"], "Checked")

    def test_catalog_output_uses_only_stored_sheet_columns(self):
        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        row = connection.execute(
            """
            SELECT 1 AS id, 'B-1' AS batch_id, 'Q-1' AS queue_id,
                   'vendor.xls' AS source_file, 'row 2' AS source_row,
                   NULL AS vendor, 'SKU-1' AS sku, '' AS style,
                   '' AS color, '' AS size, 'source qty' AS source_quantity,
                   'validated' AS validation_status, 'matched' AS tdo_match_status,
                   'variant-1' AS tdo_product_variant_id,
                   'current qty' AS current_quantity,
                   'proposed qty' AS proposed_quantity,
                   'evidence' AS reason_evidence, 'approved' AS approval_status,
                   '' AS applied_evidence, 1 AS active,
                   '{"Style":"legacy fallback"}' AS raw_json
            """
        ).fetchone()

        item = _catalog_row_out(row)

        self.assertEqual(item["style"], "")
        self.assertEqual(item["sku"], "SKU-1")
        self.assertEqual(item["current_quantity"], "current qty")
        self.assertTrue(item["active"])
        self.assertNotIn("raw_json", item)
        self.assertNotIn("sheet_style", item)
        self.assertNotIn("total_inventory", item)

    def test_provider_usage_keeps_workspace_credits_separate_from_runs(self):
        originals = (queue.get_credits, queue.get_usage_summary, queue.get_usage_daily)
        queue.get_credits = lambda: {
            "total_credits": 900,
            "_request_latency_ms": 10,
        }
        queue.get_usage_summary = lambda period, timezone_name: {
            "window": {"period": period, "timezone": timezone_name},
            "total_credits": 100,
            "_request_latency_ms": 20,
        }
        queue.get_usage_daily = lambda period, timezone_name: {
            "window": {"period": period, "timezone": timezone_name},
            "days": [],
            "_request_latency_ms": 30,
        }
        try:
            result = queue.get_viktor_provider_usage(
                period="last_7_days",
                user={"id": 1},
            )
        finally:
            queue.get_credits, queue.get_usage_summary, queue.get_usage_daily = originals

        self.assertTrue(result["available"])
        self.assertEqual(result["scope"], "workspace")
        self.assertEqual(result["credits"]["total_credits"], 900)
        self.assertEqual(result["summary"]["total_credits"], 100)
        self.assertEqual(result["request_latency_ms"], 60)
        self.assertNotIn("_request_latency_ms", result["credits"])


if __name__ == "__main__":
    unittest.main()
