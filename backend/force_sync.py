import sys
sys.path.append(r'D:\.openclaw\Product_Management\Product_Management_dashboard_db\backend')
import asyncio
from database import init_db
from services.audit_sync import sync_shopify_events, sync_theme_changes, snapshot_installed_apps

print("Init DB...")
init_db()

print("Running sync_shopify_events...")
sync_shopify_events()

print("Running sync_theme_changes...")
sync_theme_changes()

print("Running snapshot_installed_apps...")
snapshot_installed_apps()

print("Done.")
