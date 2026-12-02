"""Read-only, server-authenticated Shopify and Meta API tools for MCP clients."""
from __future__ import annotations

import json
import re
import sqlite3
from contextlib import closing
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import requests

from config import settings

TOOL_NAMES = frozenset({"commerce_api_connections", "shopify_live_query", "meta_ads_live_query", "issueaccess"})
SHOPIFY_VERSION = "2026-10"
META_FIELDS = {
    "account": "id,name,account_status,currency,timezone_name,amount_spent,balance,spend_cap",
    "campaigns": "id,name,status,effective_status,objective,daily_budget,lifetime_budget,created_time,updated_time",
    "adsets": "id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,billing_event,optimization_goal,start_time,end_time,targeting",
    "ads": "id,name,campaign_id,adset_id,status,effective_status,created_time,updated_time,creative",
    "insights": "account_id,account_name,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,date_start,date_stop,spend,impressions,reach,clicks,inline_link_clicks,cpc,cpm,ctr,frequency,actions,action_values,purchase_roas,cost_per_action_type",
}
META_DEFAULT_FIELDS = {
    **META_FIELDS,
    "insights": "campaign_id,campaign_name,date_start,date_stop,spend,impressions,reach,clicks,cpc,cpm,ctr,actions,action_values,purchase_roas",
}
BREAKDOWNS = ("age", "gender", "country", "region", "publisher_platform", "platform_position", "impression_device")


def list_tools() -> list[dict[str, Any]]:
    from services.shopify_issue_access import tool_schema

    annotations = {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": True}
    return [
        tool_schema(),
        {
            "name": "commerce_api_connections",
            "description": "List configured Shopify stores and Meta Ads account readiness without exposing credentials. Configuration only; use a live query to verify access. IA aliases IM. Never accepts or returns API tokens.",
            "annotations": annotations,
            "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
        },
        {
            "name": "shopify_live_query",
            "description": "Read live Shopify Admin GraphQL data for a configured store: products, variants/SKUs, inventory, orders/risk/fulfillments, customers, collections, metafields and reports where scopes permit. Supply one GraphQL query plus variables. Mutations and subscriptions are rejected by a GraphQL parser. Include pageInfo { hasNextPage endCursor } for every connection; request at most first:250 and repeat with after cursors. Nested connections need separate pagination. Returns the full API page, not all pages. For top sold styles across saved dashboard history use products_data_bulk; Shopify products BEST_SELLING is not a date-range units-sold report. Never send tokens. No product, order, inventory, budget or other updates are supported.",
            "annotations": annotations,
            "inputSchema": {
                "type": "object", "additionalProperties": False,
                "properties": {
                    "store": {"type": "string", "minLength": 1, "maxLength": 80, "description": "Configured store name from commerce_api_connections; e.g. TDO, WDO, KOS, IM or IA."},
                    "query": {"type": "string", "minLength": 1, "maxLength": 20000, "description": "Exactly one read-only GraphQL operation, optionally with fragments."},
                    "variables": {"type": "object", "description": "GraphQL variables, including IDs, search filters and pagination cursors."},
                },
                "required": ["store", "query"],
            },
        },
        {
            "name": "meta_ads_live_query",
            "description": "Read directly from the configured Meta Ads account: account details, campaigns, ad sets, ads, or Insights performance (spend, clicks, actions, revenue and ROAS). GET only; no edits, activation or budget changes. For insights provide since/until YYYY-MM-DD in the ad account timezone, level and optionally fields/breakdowns/sort_by. Returns one page with next_after; repeat the SAME arguments plus after for further pages. Never treats a page as the full report. Amounts and action attribution retain Meta's native units/semantics; budget/balance fields are in minor currency units. No arbitrary URLs, account overrides or tokens are accepted.",
            "annotations": annotations,
            "inputSchema": {
                "type": "object", "additionalProperties": False,
                "properties": {
                    "resource": {"type": "string", "enum": list(META_FIELDS)},
                    "fields": {"type": "array", "minItems": 1, "maxItems": 40, "uniqueItems": True, "items": {"type": "string", "enum": sorted({f for fields in META_FIELDS.values() for f in fields.split(',')})}, "description": "Optional fields; only fields belonging to the selected resource are allowed. No nested expansions."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 500, "description": "Page size, default 100. Meta may return fewer rows."},
                    "after": {"type": "string", "minLength": 1, "maxLength": 4096},
                    "since": {"type": "string", "format": "date"},
                    "until": {"type": "string", "format": "date"},
                    "level": {"type": "string", "enum": ["account", "campaign", "adset", "ad"], "description": "Insights only; default campaign."},
                    "breakdowns": {"type": "array", "maxItems": 3, "uniqueItems": True, "items": {"type": "string", "enum": list(BREAKDOWNS)}, "description": "Insights only. Meta determines compatible combinations."},
                    "time_increment": {"type": "string", "enum": ["all_days", "1"], "description": "Insights only: aggregate range or daily rows; default all_days."},
                    "campaign_ids": {"type": "array", "minItems": 1, "maxItems": 100, "items": {"type": "string", "pattern": "^[0-9]+$"}, "description": "Insights only; restrict to these campaign IDs within the configured account."},
                    "sort_by": {"type": "string", "enum": ["spend", "impressions", "reach", "clicks", "cpc", "cpm", "ctr"], "description": "Insights only; server-side sorting before pagination."},
                    "sort_dir": {"type": "string", "enum": ["ascending", "descending"], "description": "With sort_by; default descending."},
                },
                "required": ["resource"],
            },
        },
    ]


def _validate_arguments(name: str, args: dict[str, Any]) -> None:
    if not isinstance(args, dict):
        raise ValueError("Arguments must be an object")
    schema = next(tool["inputSchema"] for tool in list_tools() if tool["name"] == name)
    if set(args) - set(schema["properties"]):
        raise ValueError("Unsupported tool arguments")
    if any(key not in args for key in schema.get("required", [])):
        raise ValueError("Missing required tool arguments")
    for key, value in args.items():
        rule = schema["properties"][key]
        kind = rule["type"]
        valid = ((kind == "string" and isinstance(value, str)) or
                 (kind == "integer" and isinstance(value, int) and not isinstance(value, bool)) or
                 (kind == "object" and isinstance(value, dict)) or
                 (kind == "array" and isinstance(value, list)))
        if not valid:
            raise ValueError(f"Invalid type for {key}")
        if "enum" in rule and value not in rule["enum"]:
            raise ValueError(f"Invalid value for {key}")
        if kind == "string" and not rule.get("minLength", 0) <= len(value) <= rule.get("maxLength", 4096):
            raise ValueError(f"Invalid length for {key}")
        if kind == "integer" and not rule["minimum"] <= value <= rule["maximum"]:
            raise ValueError(f"Invalid range for {key}")
        if kind == "array":
            if not rule.get("minItems", 0) <= len(value) <= rule["maxItems"]:
                raise ValueError(f"Invalid number of items for {key}")
            item_rule = rule["items"]
            for item in value:
                if (not isinstance(item, str) or len(item) > 100 or
                    ("enum" in item_rule and item not in item_rule["enum"]) or
                    ("pattern" in item_rule and not re.fullmatch(item_rule["pattern"], item))):
                    raise ValueError(f"Invalid item for {key}")
            if rule.get("uniqueItems") and len(value) != len(set(value)):
                raise ValueError(f"Duplicate items for {key}")


def _shopify_domain(value: str) -> str:
    domain = str(value or "").strip().removeprefix("https://").rstrip("/").lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", domain):
        raise ValueError("Shopify requires a configured canonical myshopify.com domain")
    return domain


def _connections() -> dict[str, Any]:
    from services.shopify_service import get_store_creds

    names = set()
    for path in dict.fromkeys([settings.DB_PATH, settings.DATA_DB_PATH]):
        try:
            with closing(sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)) as conn:
                names.update(str(row[0]) for row in conn.execute("SELECT store_name FROM store_credentials"))
        except sqlite3.Error:
            continue
    stores = []
    for name in sorted(names):
        try:
            creds = get_store_creds(name)
            domain = _shopify_domain(creds.get("shop_domain"))
        except ValueError:
            continue
        stores.append({"store": name, "domain": domain, "token_configured": bool(creds.get("access_token"))})
    return {"shopify": stores, "meta_ads": {
        "token_configured": bool(settings.META_ADS_ACCESS_TOKEN),
        "account_configured": bool(settings.META_ADS_ACCOUNT_ID),
        "api_version": settings.META_ADS_API_VERSION,
    }, "note": "Configuration only; token validity and granted scopes are checked by live queries. No credentials are returned."}


def _request_json(service: str, method: str, url: str, **kwargs) -> tuple[dict, dict]:
    # Do not follow redirects with privileged headers or expose token-bearing URLs.
    try:
        response = requests.request(method, url, timeout=(10, 45), allow_redirects=False, **kwargs)
    except requests.RequestException:
        raise ValueError(f"{service} connection failed or timed out; retry the read query") from None
    if not 200 <= response.status_code < 300:
        if response.status_code in (401, 403):
            reason = "check configured token, scopes and account access"
        elif response.status_code == 429:
            reason = "rate limited; retry later"
        else:
            reason = "request rejected; check query parameters and API permissions"
        raise ValueError(f"{service} HTTP {response.status_code}: {reason}")
    try:
        body = response.json()
    except ValueError:
        raise ValueError(f"{service} returned an invalid JSON response") from None
    if not isinstance(body, dict):
        raise ValueError(f"{service} returned an unexpected response")
    return body, response.headers


def _shopify_query(args: dict[str, Any]) -> dict[str, Any]:
    # Parse the complete document: a prefix check could admit a later mutation.
    try:
        from graphql import GraphQLError, OperationType, parse
        from graphql.language import FragmentDefinitionNode, OperationDefinitionNode
    except ModuleNotFoundError as exc:
        if exc.name != "graphql" and not str(exc.name).startswith("graphql."):
            raise
        raise ValueError(
            "Shopify tools unavailable: install graphql-core>=3.2,<3.3 in the backend "
            "service's Python environment and restart the backend. This is a server "
            "dependency issue, not a Shopify credential issue."
        ) from None
    from services.shopify_service import get_store_creds

    try:
        document = parse(args["query"], max_tokens=5000)
    except (GraphQLError, RecursionError):
        raise ValueError("Invalid or overly complex GraphQL query") from None
    operations = [node for node in document.definitions if isinstance(node, OperationDefinitionNode)]
    if (len(operations) != 1 or operations[0].operation != OperationType.QUERY or
        any(not isinstance(node, (OperationDefinitionNode, FragmentDefinitionNode)) for node in document.definitions)):
        raise ValueError("Only one read-only GraphQL query is allowed; mutations and subscriptions are disabled")
    variables = args.get("variables", {})
    try:
        if len(json.dumps(variables, allow_nan=False)) > 50000:
            raise ValueError("GraphQL variables exceed 50000 characters")
    except (TypeError, RecursionError):
        raise ValueError("GraphQL variables must be JSON serializable") from None
    store = args["store"].strip().lower()
    if not store:
        raise ValueError("store is required")
    store = "im" if store == "ia" else store
    creds = get_store_creds(store)
    domain = _shopify_domain(creds.get("shop_domain"))
    token = str(creds.get("access_token") or "").strip()
    if not token:
        raise ValueError("No Shopify access token configured for this store")
    body, headers = _request_json("Shopify", "POST", f"https://{domain}/admin/api/{SHOPIFY_VERSION}/graphql.json",
        headers={"X-Shopify-Access-Token": token}, json={"query": args["query"], "variables": variables})
    if body.get("errors"):
        # Shopify errors can include partial data; never present it as complete.
        messages = [str(error.get("message") or "Query failed") for error in body["errors"] if isinstance(error, dict)]
        detail = "; ".join(messages).replace(token, "[redacted]")[:800]
        raise ValueError("Shopify query failed (no partial data returned): " + detail)
    if not isinstance(body.get("data"), dict):
        raise ValueError("Shopify response is missing query data")
    return {"store": store, "source": "live_shopify_admin_api", "api_version": headers.get("X-Shopify-API-Version", SHOPIFY_VERSION),
            "data": body["data"], "cost": body.get("extensions", {}).get("cost"),
            "note": "One API response. Inspect every connection's pageInfo and paginate independently; no automatic full-catalog export."}


def _meta_query(args: dict[str, Any]) -> dict[str, Any]:
    resource = args["resource"]
    default_fields = META_DEFAULT_FIELDS[resource].split(',')
    if resource == "insights":
        level = args.get("level", "campaign")
        default_fields = [f"{level}_id", f"{level}_name", *default_fields[2:]]
    fields = args.get("fields", default_fields)
    if not set(fields) <= set(META_FIELDS[resource].split(',')):
        raise ValueError("Some fields do not belong to the selected Meta resource")
    insight_keys = {"since", "until", "level", "breakdowns", "time_increment", "campaign_ids", "sort_by", "sort_dir"}
    if resource != "insights" and set(args) & insight_keys:
        raise ValueError("Date, level, breakdown, campaign filter and sort arguments require insights")
    if resource == "account" and set(args) & {"after", "limit"}:
        raise ValueError("The account resource is a single object and is not paginated")
    params: dict[str, Any] = {"fields": ",".join(fields)}
    if resource != "account":
        params["limit"] = args.get("limit", 100)
        if args.get("after"):
            params["after"] = args["after"]
    if resource == "insights":
        try:
            if any(not re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.get(key, "")) for key in ("since", "until")):
                raise ValueError("Invalid date format")
            since, until = (date.fromisoformat(args[key]) for key in ("since", "until"))
        except (KeyError, ValueError):
            raise ValueError("Insights requires since and until as YYYY-MM-DD dates") from None
        if since > until or (until - since).days > 366:
            raise ValueError("Insights date range must be ordered and at most 367 inclusive days")
        params.update(time_range=json.dumps({"since": since.isoformat(), "until": until.isoformat()}),
                      level=args.get("level", "campaign"), time_increment=args.get("time_increment", "all_days"))
        if args.get("breakdowns"):
            params["breakdowns"] = ",".join(args["breakdowns"])
        if args.get("campaign_ids"):
            params["filtering"] = json.dumps([{"field": "campaign.id", "operator": "IN", "value": args["campaign_ids"]}])
        if "sort_dir" in args and "sort_by" not in args:
            raise ValueError("sort_dir requires sort_by")
        if args.get("sort_by"):
            params["sort"] = json.dumps([args["sort_by"] + "_" + args.get("sort_dir", "descending")])
    account = str(settings.META_ADS_ACCOUNT_ID or "").strip().removeprefix("act_")
    token = str(settings.META_ADS_ACCESS_TOKEN or "").strip()
    version = settings.META_ADS_API_VERSION
    if not token or not re.fullmatch(r"[0-9]+", account):
        raise ValueError("Configure META_ADS_ACCESS_TOKEN and META_ADS_ACCOUNT_ID on the server")
    if not re.fullmatch(r"v[0-9]+\.[0-9]+", version):
        raise ValueError("Invalid configured Meta API version")
    path = f"act_{account}" + ("" if resource == "account" else f"/{resource}")
    body, _ = _request_json("Meta", "GET", f"https://graph.facebook.com/{version}/{path}",
                            headers={"Authorization": f"Bearer {token}"}, params=params)
    if body.get("error"):
        raise ValueError("Meta query failed; check token permissions, fields and breakdown compatibility")
    if resource == "account":
        rows, after, has_more = [body], None, False
    else:
        rows = body.get("data")
        if not isinstance(rows, list):
            raise ValueError("Meta response is missing its data list")
        paging = body.get("paging") or {}
        has_more = bool(paging.get("next"))
        after = (paging.get("cursors") or {}).get("after") if has_more else None
        if has_more and (not isinstance(after, str) or not after or after == args.get("after")):
            raise ValueError("Meta returned an unusable pagination cursor; retry with a smaller date range")
    # Return only the opaque cursor. Meta paging URLs can contain access tokens.
    return {"source": "live_meta_marketing_api", "account_id": f"act_{account}", "api_version": version,
            "resource": resource, "data": rows, "returned_count": len(rows), "has_more": has_more, "next_after": after,
            "query": {key: value for key, value in args.items() if key != "after"},
            "note": "One page; repeat with next_after and identical filters. Insight dates use the ad account timezone. Values retain Meta's native units and attribution."}


def call_tool(name: str, args: dict[str, Any]) -> dict[str, Any]:
    if name not in TOOL_NAMES:
        raise ValueError("Unknown live API tool")
    _validate_arguments(name, args)
    from services.shopify_issue_access import audit_issues

    handlers = {"commerce_api_connections": lambda _: _connections(), "shopify_live_query": _shopify_query, "meta_ads_live_query": _meta_query,
                "issueaccess": lambda args: audit_issues(args, _shopify_query)}
    result = handlers[name](args)
    result.update(tool=name, generated_at=datetime.now(timezone.utc).isoformat())
    return result
