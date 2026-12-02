import sys, json, os, time
from datetime import date, timedelta
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths
# meta_ads_service lives in the backend package, two levels up.
sys.path.insert(0, paths.BACKEND)
from services.ads import meta_ads_service as m

OUT = paths.cache_dir("adsdata")
END = date.fromisoformat(paths.END)
START = date.fromisoformat(paths.START)
TR = json.dumps({"since": START.isoformat(), "until": END.isoformat()})
print("range:", START, "->", END)

BASE = "spend,impressions,reach,frequency,clicks,ctr,cpc,cpm,actions,action_values,inline_link_clicks,inline_link_click_ctr,cost_per_inline_link_click,outbound_clicks,unique_clicks"

def grab(name, fields, params, retries=3):
    path = os.path.join(OUT, name + ".json")
    if os.path.exists(path):
        print(f"  skip {name} (cached)"); return json.load(open(path))
    for attempt in range(retries):
        try:
            p = {"time_range": TR}; p.update(params)
            rows = m._call_meta(m.ACCOUNT_ID, fields, p, timeout=120)
            json.dump(rows, open(path, "w"), indent=1)
            print(f"  {name}: {len(rows)} rows")
            return rows
        except Exception as e:
            print(f"  {name} attempt {attempt+1} failed: {e}")
            time.sleep(5)
    json.dump([], open(path, "w")); return []

print("1. account totals / daily")
grab("account_total", BASE, {"level": "account"})
grab("account_daily", BASE, {"level": "account", "time_increment": 1})

print("2. campaigns")
grab("campaign_total", "campaign_id,campaign_name,objective," + BASE, {"level": "campaign"})
grab("campaign_daily", "campaign_id,campaign_name," + BASE, {"level": "campaign", "time_increment": 1})

print("3. ad sets")
grab("adset_total", "campaign_id,campaign_name,adset_id,adset_name," + BASE, {"level": "adset"})

print("4. ads")
grab("ad_total", "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name," + BASE, {"level": "ad"})

print("5. breakdowns (account level)")
grab("bd_placement", BASE, {"level": "account", "breakdowns": "publisher_platform,platform_position"})
grab("bd_device", BASE, {"level": "account", "breakdowns": "impression_device"})
grab("bd_agegender", BASE, {"level": "account", "breakdowns": "age,gender"})
grab("bd_country", BASE, {"level": "account", "breakdowns": "country"})
grab("bd_hour", BASE, {"level": "account", "breakdowns": "hourly_stats_aggregated_by_advertiser_time_zone"})

print("6. campaign x placement")
grab("bd_campaign_placement", "campaign_id,campaign_name," + BASE,
     {"level": "campaign", "breakdowns": "publisher_platform,platform_position"})

print("7. statuses & budgets")
sp = os.path.join(OUT, "status_campaign.json")
if not os.path.exists(sp):
    json.dump(m._fetch_campaign_statuses_and_budgets(), open(sp, "w"), indent=1)
print("  campaigns:", len(json.load(open(sp))))

ads = json.load(open(os.path.join(OUT, "ad_total.json")))
asets = json.load(open(os.path.join(OUT, "adset_total.json")))
p2 = os.path.join(OUT, "status_adset.json")
if not os.path.exists(p2):
    ids = sorted({str(r["adset_id"]) for r in asets if r.get("adset_id")})
    json.dump(m._fetch_adset_statuses(ids), open(p2, "w"), indent=1)
print("  adsets:", len(json.load(open(p2))))
p3 = os.path.join(OUT, "status_ad.json")
if not os.path.exists(p3):
    ids = sorted({str(r["ad_id"]) for r in ads if r.get("ad_id")})
    json.dump(m._fetch_ad_statuses(ids), open(p3, "w"), indent=1)
print("  ads:", len(json.load(open(p3))))
print("DONE")
