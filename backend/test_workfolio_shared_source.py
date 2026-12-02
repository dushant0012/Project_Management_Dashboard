import unittest
import base64
import json
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

from fastapi import HTTPException

from services import custom_page_workfolio_source as custom
from services import workfolio_api as api
from services import workfolio_service


DAY = date(2026, 11, 11)
EMAIL = "worker@example.com"
DIRECTORY = [{"email": EMAIL, "displayName": "Worker", "team": [{"teamId": "team", "teamName": "Team"}]}]
RECORDS = [{"email": EMAIL, "totalSummary": {"totalProductiveSec": 9900}, "dayWiseSummary": [
    {"date": DAY.isoformat(), "workSec": 3600, "idleSec": 600,
     "productiveSec": 2700, "neutralSec": 600, "unproductiveSec": 300},
    {"date": (DAY - timedelta(days=1)).isoformat(), "workSec": 7200},
]}]


class SharedWorkfolioSourceTests(unittest.TestCase):
    def setUp(self):
        api._cache.clear()
        api._cache_sizes.clear()
        for target, name, kwargs in (
            (api, "get_redis", {"return_value": None}),
            (api, "reporting_timezone", {"return_value": "UTC"}),
            (api.settings, "WORKFOLIO_API_TOKEN", {"new": "test-only"}),
            (api, "_load_employees", {"return_value": DIRECTORY}),
            (api, "_write_summary_disk", {"return_value": None}),
        ):
            mock = patch.object(target, name, **kwargs)
            mock.start()
            self.addCleanup(mock.stop)
        self.addCleanup(api._cache.clear)
        self.addCleanup(api._cache_sizes.clear)

    def test_tdo_and_custom_share_records_dates_and_forced_refresh(self):
        with patch.object(api, "_get", return_value=RECORDS) as request:
            standard = api.build_productivity(DAY, DAY, None, force_refresh=True)
            snapshot = custom.fetch_workfolio_snapshot(DAY, DAY)
            self.assertEqual(request.call_count, 1)
            standard_employee = next(iter(standard["employees"].values()))
            employee = next(iter(snapshot["employees"].values()))
            self.assertEqual(standard_employee["stats"]["totalWorkMin"], employee["stats"]["totalWorkMin"])
            self.assertEqual(employee["days"][0]["workMin"], 60)
            self.assertEqual(employee["appDays"][DAY.isoformat()]["p"], 45)
            self.assertEqual(standard_employee["stats"]["pMin"], 45)
            self.assertEqual([day["date"] for day in employee["days"]], [DAY.isoformat()])
            self.assertEqual(snapshot["source_fetched_at"], api.load_timesheets(DAY, DAY)["source_fetched_at"])
            self.assertEqual(snapshot["source"], "api")
            self.assertEqual(snapshot["teams"], [{"id": "team", "name": "Team"}])

            custom.fetch_workfolio_snapshot(DAY, DAY, force_refresh=True)
            self.assertEqual(request.call_count, 2)
            api.build_productivity(DAY, DAY, None, force_refresh=True)
            self.assertEqual(request.call_count, 3)
            api.load_timesheets(DAY - timedelta(days=1), DAY - timedelta(days=1))
            self.assertEqual(request.call_count, 4)

    def test_custom_api_failure_never_uses_google_sheet(self):
        with patch.object(api, "_get", side_effect=api.WorkfolioApiError("Unavailable")), \
                patch.object(workfolio_service, "fetch_workfolio_sheet") as sheet:
            with self.assertRaises(HTTPException) as raised:
                custom.fetch_workfolio_snapshot(DAY, DAY, force_refresh=True)
            self.assertEqual(raised.exception.status_code, 502)
            sheet.assert_not_called()


class ReportingTimezoneTests(unittest.TestCase):
    def setUp(self):
        api._cache.clear()
        api._cache_sizes.clear()
        redis = patch.object(api, "get_redis", return_value=None)
        redis.start()
        self.addCleanup(redis.stop)
        self.addCleanup(api._cache.clear)
        self.addCleanup(api._cache_sizes.clear)

    def test_timezone_comes_from_workfolio_and_is_cached(self):
        claim = base64.urlsafe_b64encode(json.dumps({"organisationId": "test-org"}).encode()).decode().rstrip("=")
        payload = {"data": {"getOrganisationSettings": [{"featureName": "organisationTimezone", "value": "America/Los_Angeles"}]}}
        with patch.object(api.settings, "WORKFOLIO_API_TOKEN", f"test.{claim}.signature"), \
                patch.object(api, "_request", return_value=payload) as request:
            self.assertEqual(api.reporting_timezone(), "America/Los_Angeles")
            self.assertEqual(api.reporting_timezone(), "America/Los_Angeles")
            self.assertEqual(request.call_count, 1)
            self.assertEqual(request.call_args.kwargs["graphql"]["variables"], {"organisationId": "test-org"})
            api.reporting_timezone(force_refresh=True)
            self.assertEqual(request.call_count, 2)

    def test_day_bounds_and_events_follow_organisation_timezone(self):
        start, end = api._bounds_ms(date(2026, 11, 10), date(2026, 11, 10), "America/Los_Angeles")
        self.assertEqual(datetime.fromtimestamp(start / 1000, timezone.utc).isoformat(), "2026-11-10T08:00:00+00:00")
        self.assertEqual(datetime.fromtimestamp(end / 1000, timezone.utc).isoformat(), "2026-11-11T07:59:59.999000+00:00")
        for day, hours in ((date(2026, 3, 8), 23), (date(2026, 11, 1), 25)):
            start, end = api._bounds_ms(day, day, "America/Los_Angeles")
            self.assertEqual(end - start + 1, hours * 3_600_000)
        self.assertEqual(api._instant_date("2026-11-11T07:59:59Z", "America/Los_Angeles"), date(2026, 11, 10))
        self.assertEqual(api._instant_date("2026-11-11T08:00:00Z", "America/Los_Angeles"), date(2026, 11, 11))
        self.assertEqual(api._instant_date("2026-11-10"), date(2026, 11, 10))

    def test_app_records_after_utc_midnight_stay_on_workfolio_day(self):
        rows = [{"id": "included", "email": EMAIL, "date": "2026-11-11T07:59:00Z", "title": "Code", "totalSec": 60, "productivityStatus": "productive"},
                {"id": "excluded", "email": EMAIL, "date": "2026-11-11T08:00:00Z", "title": "Code", "totalSec": 60, "productivityStatus": "productive"}]
        with patch.object(api, "reporting_timezone", return_value="America/Los_Angeles"), \
                patch.object(api, "_get", return_value={"appUsageHistory": rows, "nextOffset": None}):
            result = custom._apps(date(2026, 11, 10), date(2026, 11, 10), EMAIL)
        self.assertEqual(list(result["appDays"]), ["2026-11-10"])
        self.assertEqual(result["appDays"]["2026-11-10"]["p"], 1)


if __name__ == "__main__":
    unittest.main()
