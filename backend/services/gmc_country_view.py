"""Country views use actual Google destination/issue countries, not feed labels."""
from collections import defaultdict

from services.gmc_status_summary import _gmc_approval_status, _gmc_bucket_from_statuses, _new_gmc_bucket
from services.merchant_product_status import DESTINATIONS, build_product_details


def statuses_from_details(details):
    issues = defaultdict(list)
    for issue in details["issues"]:
        for occurrence in issue["occurrences"]:
            name = occurrence["channel"]
            issues[occurrence["offer_id"]].append({
                "code": issue["code"], "severity": issue["severity"],
                "description": issue["description"], "detail": issue["detail"],
                "resolution": issue["resolution"], "documentation": issue["documentation"],
                "attributeName": issue["attribute"], "reportingContext": name,
                "destination": DESTINATIONS.get(name, name),
                "applicableCountries": occurrence["countries"], "servability": occurrence["servability"],
            })
    statuses = []
    for offer in details["offers"]:
        destinations = []
        for channel in offer["channels"]:
            states = [state for state in ("approved", "disapproved", "pending") if channel[state]]
            for state in states or ["unknown"]:
                destinations.append({"reportingContext": channel["name"],
                    "destination": DESTINATIONS.get(channel["name"], channel["name"]), "status": state,
                    **{f"{key}Countries": channel[key] for key in ("approved", "disapproved", "pending")}})
        statuses.append({"productId": offer["offer_id"], "destinationStatuses": destinations,
                         "itemLevelIssues": issues[offer["offer_id"]], "lastUpdateDate": offer.get("last_update"),
                         "googleExpirationDate": offer.get("expiration")})
    return statuses


def empty_summary():
    summary = _new_gmc_bucket()
    summary.pop("codes")
    summary.pop("descriptions")
    return {**summary, "gmc_approval_status": "unknown", "gmc_top_codes": [], "gmc_top_issues": []}


def country_statuses(statuses, country):
    result = []
    for status in statuses:
        destinations = []
        seen = set()
        for destination in status.get("destinationStatuses", []):
            state = destination["status"]
            key = (destination["reportingContext"], state)
            if country not in destination.get(f"{state}Countries", []) or key in seen:
                continue
            seen.add(key)
            destinations.append({**destination, **{f"{s}Countries": [country] if country in destination.get(f"{s}Countries", []) else [] for s in ("approved", "disapproved", "pending")}})
        issues = [{**issue, "applicableCountries": [country]} for issue in status.get("itemLevelIssues", []) if country in issue.get("applicableCountries", [])]
        known_countries = {c for d in status.get("destinationStatuses", []) for s in ("approved", "disapproved", "pending") for c in d.get(f"{s}Countries", [])}
        if destinations or issues or (not known_countries and status["productId"].split(":", 3)[2] == country):
            result.append({**status, "destinationStatuses": destinations, "itemLevelIssues": issues})
    return result


def country_summaries(details, statuses=None):
    statuses = statuses if statuses is not None else statuses_from_details(details)
    countries = {"US", "GB", *details["coverage"]["feed_labels"]}
    countries.update(c for s in statuses for d in s.get("destinationStatuses", []) for state in ("approved", "disapproved", "pending") for c in d.get(f"{state}Countries", []))
    countries.update(c for s in statuses for i in s.get("itemLevelIssues", []) for c in i.get("applicableCountries", []))
    summaries = {}
    for country in countries:
        summary = _gmc_bucket_from_statuses(country_statuses(statuses, country)).get(details["product_id"], empty_summary())
        summary["gmc_snapshot_partial"] = details.get("summary", {}).get("gmc_snapshot_partial", False)
        summary["gmc_approval_status"] = _gmc_approval_status(summary)
        summary["gmc_country"] = country
        summaries[country] = summary
    return summaries


def country_details(details, country):
    if not country or country == "all":
        return details
    statuses = country_statuses(statuses_from_details(details), country)
    summary = country_summaries(details).get(country, empty_summary())
    missing = details["coverage"].get("missing_offers", [])
    unchecked = details["coverage"].get("unchecked_offers", [])
    requested = {offer["offer_id"] for offer in details["offers"] if offer["feed_label"] == country}
    requested.update(s["productId"] for s in statuses)
    requested.update(offer_id for offer_id in missing + unchecked if offer_id.split(":", 3)[2] == country)
    filtered = build_product_details(details["product_id"], statuses, details["offers"], sorted(requested), summary)
    filtered["fetched_at"] = details["fetched_at"]
    filtered["coverage"]["requested_variants"] = details["coverage"]["requested_variants"]
    filtered["coverage"]["missing_offers"] = [v for v in missing if v in requested]
    filtered["coverage"]["unchecked_offers"] = [v for v in unchecked if v in requested]
    return {**details, **filtered, "country": country}
