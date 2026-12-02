"""Registry-defined feature permissions without dashboard-specific SQL columns."""
import sqlite3

from fastapi import HTTPException

from dashboard_catalog import features_by_section, permission_sections
from audit import record_audit
from database import get_identity_admin_db, get_user_db, identity_storage_table
from models import SECTION_VIEW_FIELDS, VISIBILITY_FIELDS, normalize_section_permissions
from services.dashboard_menu import menu_snapshot
from services.connection_sheets import require_connection_sheet_feature


def ensure_dashboard_feature_schema(conn=None) -> None:
    if conn is None:
        with get_identity_admin_db() as db:
            ensure_dashboard_feature_schema(db)
        return
    identity_table = identity_storage_table(conn)

    def create_table(name):
        conn.execute(f"""
        CREATE TABLE IF NOT EXISTS {name} (
            user_id INTEGER NOT NULL,
            section TEXT NOT NULL,
            feature_key TEXT NOT NULL,
            allowed INTEGER NOT NULL DEFAULT 0 CHECK(allowed IN (0, 1)),
            PRIMARY KEY (user_id, section, feature_key),
            FOREIGN KEY (user_id) REFERENCES {identity_table}(id) ON DELETE CASCADE
        )
        """)

    create_table("user_dashboard_feature_grants")
    apply_feature_grant_migrations(conn)
    foreign_keys = conn.execute("PRAGMA foreign_key_list(user_dashboard_feature_grants)").fetchall()
    if any(row[2] == identity_table and row[3] == "user_id" and row[4] == "id" and row[6] == "CASCADE" for row in foreign_keys):
        return
    # Earlier development startup may have created a reference to users_data,
    # which is a VIEW in hitl.db. SQLite cannot enforce a foreign key to a view.
    # Rebuild atomically while preserving every grant for an existing account.
    total = conn.execute("SELECT COUNT(*) FROM user_dashboard_feature_grants").fetchone()[0]
    preserved = conn.execute(f"SELECT COUNT(*) FROM user_dashboard_feature_grants g JOIN {identity_table} u ON u.id = g.user_id").fetchone()[0]
    record_audit(
        user={"id": None, "role": "system"}, action="schema.dashboard_features_identity_fk",
        resource_type="database_schema", resource_id="user_dashboard_feature_grants",
        old_value={"foreign_key_targets": [row[2] for row in foreign_keys], "rows": total},
        new_value={"identity_table": identity_table, "preserved_rows": preserved, "orphan_rows_removed": total - preserved},
        reason="Use the physical identity table for dashboard feature grants", conn=conn,
    )
    create_table("user_dashboard_feature_grants_rebuild")
    conn.execute(f"""
        INSERT INTO user_dashboard_feature_grants_rebuild (user_id, section, feature_key, allowed)
        SELECT g.user_id, g.section, g.feature_key, g.allowed
        FROM user_dashboard_feature_grants g JOIN {identity_table} u ON u.id = g.user_id
    """)
    conn.execute("DROP TABLE user_dashboard_feature_grants")
    conn.execute("ALTER TABLE user_dashboard_feature_grants_rebuild RENAME TO user_dashboard_feature_grants")


# One-time grants that keep existing access when a dashboard gains new
# per-person keys. Each runs once (tracked by name), so later grants stay manual.
# A tuple of source columns requires every flag; multiple rules for the same
# feature are alternatives. This preserves compound legacy access without
# granting a new capability to everyone who can merely open its dashboard.
# rule: (feature section, feature key, source section, source column(s))
# One-time copies when a dashboard moves to its own access section:
# name -> (new section, section whose grants it copies). Each runs once.
SECTION_SPLIT_MIGRATIONS: dict[str, tuple[str, str]] = {
    "social_media_split_from_ads_2026_09_25": ("social_media", "ads"),
}

# One-time grants when an open-to-everyone dashboard gets its own switch:
# name -> section. Every existing non-admin user gets View and Edit once.
SECTION_OPEN_TO_ALL_MIGRATIONS: dict[str, str] = {
    "ai_assistant_own_access_2026_09_25": "ai_assistant",
}

FeatureGrantRule = tuple[str, str, str, str | tuple[str, ...]]
FEATURE_GRANT_MIGRATIONS: dict[str, tuple[FeatureGrantRule, ...]] = {
    "alt_tag_overview_2026_09_25": (
        ("collection", "can_feature_alt_tag_overview", "collection", ("can_view",)),
    ),
    "alt_tag_connection_sheet_2026_09_25": (
        ("collection", "can_feature_alt_tag_connection_sheet", "collection", ("can_view",)),
    ),
    "alt_tag_connection_2026_09_25": (
        ("collection", "can_feature_alt_tag_connection", "collection", ("can_view",)),
    ),
    "alt_tag_refresh_2026_09_25": (
        ("collection", "can_feature_alt_tag_refresh", "collection", ("can_view",)),
    ),
    "alt_tag_live_sync_2026_09_25": (
        ("collection", "can_feature_alt_tag_live_sync", "collection", ("can_view",)),
    ),
    "alt_tag_columns_2026_09_25": (
        ("collection", "can_feature_alt_tag_columns", "collection", ("can_view",)),
    ),
    "alt_tag_image_2026_09_25": (
        ("collection", "can_feature_alt_tag_image", "collection", ("can_view",)),
    ),
    "alt_tag_edit_cells_2026_09_25": (
        ("collection", "can_feature_alt_tag_edit_cells", "collection", ("can_view", "can_edit",)),
    ),
    "alt_tag_add_rows_2026_09_25": (
        ("collection", "can_feature_alt_tag_add_rows", "collection", ("can_view", "can_edit",)),
    ),
    "alt_tag_delete_rows_2026_09_25": (
        ("collection", "can_feature_alt_tag_delete_rows", "collection", ("can_view", "can_edit",)),
    ),
    "alt_tag_add_columns_2026_09_25": (
        ("collection", "can_feature_alt_tag_add_columns", "collection", ("can_view", "can_edit",)),
    ),
    "alt_tag_edit_columns_2026_09_25": (
        ("collection", "can_feature_alt_tag_edit_columns", "collection", ("can_view", "can_edit",)),
    ),
    "alt_tag_delete_columns_2026_09_25": (
        ("collection", "can_feature_alt_tag_delete_columns", "collection", ("can_view", "can_edit",)),
    ),
    "collection_overview_2026_09_25": (
        ("collection", "can_feature_collection_overview", "collection", ("can_view",)),
    ),
    "collection_connection_sheet_2026_09_25": (
        ("collection", "can_feature_collection_connection_sheet", "collection", ("can_view",)),
    ),
    "collection_connections_2026_09_25": (
        ("collection", "can_feature_collection_connections", "collection", ("can_view",)),
    ),
    "collection_details_2026_09_25": (
        ("collection", "can_feature_collection_details", "collection", ("can_view",)),
    ),
    "collection_detail_overview_2026_09_25": (
        ("collection", "can_feature_collection_detail_overview", "collection", ("can_view",)),
    ),
    "collection_detail_work_2026_09_25": (
        ("collection", "can_feature_collection_detail_work", "collection", ("can_view",)),
    ),
    "collection_detail_analytics_2026_09_25": (
        ("collection", "can_feature_collection_detail_analytics", "collection", ("can_view",)),
    ),
    "collection_detail_notes_2026_09_25": (
        ("collection", "can_feature_collection_detail_notes", "collection", ("can_view",)),
    ),
    "collection_image_2026_09_25": (
        ("collection", "can_feature_collection_image", "collection", ("can_view",)),
    ),
    "collection_ga4_chart_2026_09_25": (
        ("collection", "can_feature_collection_ga4_chart", "collection", ("can_view",)),
    ),
    "collection_semrush_chart_2026_09_25": (
        ("collection", "can_feature_collection_semrush_chart", "collection", ("can_view",)),
    ),
    "collection_sync_shopify_2026_09_25": (
        ("collection", "can_feature_collection_sync_shopify", "collection", ("can_view",)),
    ),
    "collection_sync_ga4_2026_09_25": (
        ("collection", "can_feature_collection_sync_ga4", "collection", ("can_view",)),
    ),
    "collection_sync_semrush_2026_09_25": (
        ("collection", "can_feature_collection_sync_semrush", "collection", ("can_view",)),
    ),
    "collection_frontend_sync_2026_09_25": (
        ("collection", "can_feature_collection_frontend_sync", "collection", ("can_view", "can_edit",)),
        ("collection", "can_feature_collection_frontend_sync", "products", ("can_view", "can_edit",)),
    ),
    "collection_frontend_logs_2026_09_25": (
        ("collection", "can_feature_collection_frontend_logs", "collection", ("can_view",)),
    ),
    "collection_frontend_logs_refresh_2026_09_25": (
        ("collection", "can_feature_collection_frontend_logs_refresh", "collection", ("can_view",)),
    ),
    "collection_analytics_refresh_2026_09_25": (
        ("collection", "can_feature_collection_analytics_refresh", "collection", ("can_view",)),
    ),
    "collection_notes_edit_2026_09_25": (
        ("collection", "can_feature_collection_notes_edit", "collection", ("can_view", "can_edit",)),
        ("collection", "can_feature_collection_notes_edit", "products", ("can_view", "can_edit",)),
    ),
    "collection_work_panel_2026_09_25": (
        ("collection", "can_feature_collection_work_panel", "collection", ("can_view",)),
    ),
    "collection_work_actions_2026_09_25": (
        ("collection", "can_feature_collection_work_actions", "collection", ("can_view",)),
    ),
    "collection_assign_task_2026_09_25": (
        ("collection", "can_feature_collection_assign_task", "collection", ("can_view",)),
    ),
    "collection_access_2026_09_25": (),
    "collection_access_edit_2026_09_25": (),
    "risky_overview_2026_09_25": (
        ("risky_orders", "can_feature_risky_overview", "risky_orders", ("can_view",)),
    ),
    "risky_connection_sheet_2026_09_25": (
        ("risky_orders", "can_feature_risky_connection_sheet", "risky_orders", ("can_view",)),
    ),
    "risky_connection_2026_09_25": (
        ("risky_orders", "can_feature_risky_connection", "risky_orders", ("can_view",)),
    ),
    "risky_details_2026_09_25": (
        ("risky_orders", "can_feature_risky_details", "risky_orders", ("can_view",)),
    ),
    "risky_edit_rows_2026_09_25": (
        ("risky_orders", "can_feature_risky_edit_rows", "risky_orders", ("can_view", "can_edit",)),
    ),
    "risky_refresh_2026_09_25": (
        ("risky_orders", "can_feature_risky_refresh", "risky_orders", ("can_view",)),
    ),
    "risky_work_2026_09_25": (
        ("risky_orders", "can_feature_risky_work", "risky_orders", ("can_view",)),
    ),
    "risky_work_actions_2026_09_25": (
        ("risky_orders", "can_feature_risky_work_actions", "risky_orders", ("can_view",)),
    ),
    "sh_upload_preview_2026_09_25": (
        ("stylehub", "can_feature_sh_upload_preview", "stylehub", ("can_view",)),
    ),
    "reviews_store_2026_09_25": (
        ("reviews", "can_feature_reviews_store", "reviews", ("can_view",)),
    ),
    "reviews_connection_sheet_2026_09_25": (
        ("reviews", "can_feature_reviews_connection_sheet", "reviews", ("can_view",)),
    ),
    "reviews_connection_2026_09_25": (
        ("reviews", "can_feature_reviews_connection", "reviews", ("can_view",)),
    ),
    "reviews_refresh_2026_09_25": (
        ("reviews", "can_feature_reviews_refresh", "reviews", ("can_view",)),
    ),
    "reviews_store_details_2026_09_25": (
        ("reviews", "can_feature_reviews_store_details", "reviews", ("can_view",)),
    ),
    "reviews_store_export_2026_09_25": (
        ("reviews", "can_feature_reviews_store_export", "reviews", ("can_view",)),
    ),
    "reviews_style_export_2026_09_25": (
        ("reviews", "can_feature_reviews_style_export", "reviews", ("can_view",)),
    ),
    "reviews_store_edit_2026_09_25": (
        ("reviews", "can_feature_reviews_store_edit", "reviews", ("can_view", "can_edit",)),
    ),
    "security_shopify_logs_2026_09_25": (
        ("security", "can_feature_security_shopify_logs", "security", ("can_view",)),
    ),
    "security_security_audit_2026_09_25": (
        ("security", "can_feature_security_security_audit", "security", ("can_view",)),
    ),
    "security_clone_detection_2026_09_25": (
        ("security", "can_feature_security_clone_detection", "security", ("can_view",)),
    ),
    "security_connection_sheet_2026_09_25": (
        ("security", "can_feature_security_connection_sheet", "security", ("can_view",)),
    ),
    "security_connections_2026_09_25": (
        ("security", "can_feature_security_connections", "security", ("can_view",)),
    ),
    "security_image_2026_09_25": (
        ("security", "can_feature_security_image", "security", ("can_view",)),
    ),
    "security_refresh_2026_09_25": (
        ("security", "can_feature_security_refresh", "security", ("can_view",)),
    ),
    "security_sync_2026_09_25": (
        ("security", "can_feature_security_sync", "security", ("can_view",)),
    ),
    "security_cs_product_logs_2026_09_25": (
        ("security", "can_feature_security_cs_product_logs", "security", ("can_view",)),
    ),
    "security_cs_security_audit_2026_09_25": (
        ("security", "can_feature_security_cs_security_audit", "security", ("can_view",)),
    ),
    "security_cs_clone_detection_2026_09_25": (
        ("security", "can_feature_security_cs_clone_detection", "security", ("can_view",)),
    ),
    "security_cs_audit_feed_2026_09_25": (
        ("security", "can_feature_security_cs_audit_feed", "security", ("can_view",)),
    ),
    "security_cs_audit_apps_2026_09_25": (
        ("security", "can_feature_security_cs_audit_apps", "security", ("can_view",)),
    ),
    "security_cs_clone_captcha_2026_09_25": (
        ("security", "can_feature_security_cs_clone_captcha", "security", ("can_view",)),
    ),
    "security_cs_clone_candidates_2026_09_25": (
        ("security", "can_feature_security_cs_clone_candidates", "security", ("can_view",)),
    ),
    "security_audit_feed_2026_09_25": (
        ("security", "can_feature_security_audit_feed", "security", ("can_view",)),
    ),
    "security_audit_apps_2026_09_25": (
        ("security", "can_feature_security_audit_apps", "security", ("can_view",)),
    ),
    "security_audit_feed_refresh_2026_09_25": (
        ("security", "can_feature_security_audit_feed_refresh", "security", ("can_view",)),
    ),
    "security_audit_apps_refresh_2026_09_25": (
        ("security", "can_feature_security_audit_apps_refresh", "security", ("can_view",)),
    ),
    "security_clone_methods_2026_09_25": (
        ("security", "can_feature_security_clone_methods", "security", ("can_view",)),
    ),
    "security_clone_scan_2026_09_25": (
        ("security", "can_feature_security_clone_scan", "security", ("can_view",)),
    ),
    "security_clone_captcha_check_2026_09_25": (
        ("security", "can_feature_security_clone_captcha_check", "security", ("can_view",)),
    ),
    "security_clone_export_2026_09_25": (
        ("security", "can_feature_security_clone_export", "security", ("can_view",)),
    ),
    "security_clone_details_2026_09_25": (
        ("security", "can_feature_security_clone_details", "security", ("can_view",)),
    ),
    "productivity_productivity_2026_09_25": (
        ("productivity", "can_feature_productivity_productivity", "productivity", ("can_view",)),
    ),
    "productivity_access_2026_09_25": (
        ("productivity", "can_feature_productivity_access", "productivity", ("can_view",)),
    ),
    "productivity_overview_2026_09_25": (
        ("productivity", "can_feature_productivity_overview", "productivity", ("can_view",)),
    ),
    "productivity_sheet_info_2026_09_25": (
        ("productivity", "can_feature_productivity_sheet_info", "productivity", ("can_view",)),
    ),
    "productivity_refresh_2026_09_25": (
        ("productivity", "can_feature_productivity_refresh", "productivity", ("can_view",)),
    ),
    "productivity_employee_info_2026_09_25": (
        ("productivity", "can_feature_productivity_employee_info", "productivity", ("can_view",)),
    ),
    "productivity_day_breakdown_2026_09_25": (
        ("productivity", "can_feature_productivity_day_breakdown", "productivity", ("can_view",)),
    ),
    "productivity_weekly_apps_2026_09_25": (
        ("productivity", "can_feature_productivity_weekly_apps", "productivity", ("can_view",)),
    ),
    "productivity_screenshots_2026_10_12": (
        ("productivity", "can_feature_productivity_screenshots", "productivity", ("can_view",)),
    ),
    # Access controls were and remain admin-only. Admins are already implicitly
    # allowed by the feature engine; these audited migrations grant no new
    # persisted rights to non-admins. Each name maps to its same-suffix feature.
    "productivity_access_core_2026_09_25": (),
    "productivity_access_merchandising_2026_09_25": (),
    "productivity_access_operations_2026_09_25": (),
    "productivity_access_tools_2026_09_25": (),
    "productivity_access_people_2026_09_25": (),
    "productivity_access_team_2026_09_25": (),
    "productivity_access_edit_2026_09_25": (),
    "email_overview_2026_09_25": (
        ("email", "can_feature_email_overview", "email", ("can_view",)),
    ),
    "email_connection_sheet_2026_09_25": (
        ("email", "can_feature_email_connection_sheet", "email", ("can_view",)),
    ),
    "email_connections_2026_09_25": (
        ("email", "can_feature_email_connections", "email", ("can_view",)),
    ),
    "email_cs_klaviyo_2026_09_25": (
        ("email", "can_feature_email_cs_klaviyo", "email", ("can_view",)),
    ),
    "email_cs_tdo_2026_09_25": (
        ("email", "can_feature_email_cs_tdo", "email", ("can_view",)),
    ),
    "email_cs_wdo_kos_im_2026_09_25": (
        ("email", "can_feature_email_cs_wdo_kos_im", "email", ("can_view",)),
    ),
    "email_columns_2026_09_25": (
        ("email", "can_feature_email_columns", "email", ("can_view",)),
    ),
    "email_refresh_2026_09_25": (
        ("email", "can_feature_email_refresh", "email", ("can_view",)),
    ),
    "email_sync_2026_09_25": (
        ("email", "can_feature_email_sync", "email", ("can_view", "can_edit",)),
    ),
    "email_hierarchy_2026_09_25": (
        ("email", "can_feature_email_hierarchy", "email", ("can_view",)),
    ),
    "email_image_2026_09_25": (
        ("email", "can_feature_email_image", "email", ("can_view",)),
    ),
    "email_metric_chart_2026_09_25": (
        ("email", "can_feature_email_metric_chart", "email", ("can_view",)),
    ),
    "email_details_2026_09_25": (
        ("email", "can_feature_email_details", "email", ("can_view",)),
    ),
    "email_sheet_edit_2026_09_25": (
        ("email", "can_feature_email_sheet_edit", "email", ("can_view", "can_edit",)),
    ),
    "email_sync_store_2026_09_25": (
        ("email", "can_feature_email_sync_store", "email", ("can_view", "can_edit",)),
    ),
    "email_account_refresh_2026_09_25": (
        ("email", "can_feature_email_account_refresh", "email", ("can_view", "can_sub_view_email_klaviyo",)),
    ),
    "email_plan_gallery_2026_09_25": (
        ("email", "can_feature_email_plan_gallery", "email", ("can_view", "can_sub_view_email_klaviyo",)),
    ),
    "email_plan_image_2026_09_25": (
        ("email", "can_feature_email_plan_image", "email", ("can_view", "can_sub_view_email_klaviyo",)),
    ),
    "email_detail_overview_2026_09_25": (
        ("email", "can_feature_email_detail_overview", "email", ("can_view",)),
    ),
    "email_detail_info_2026_09_25": (
        ("email", "can_feature_email_detail_info", "email", ("can_view",)),
    ),
    "email_detail_activity_2026_09_25": (
        ("email", "can_feature_email_detail_activity", "email", ("can_view",)),
    ),
    "email_detail_image_2026_09_25": (
        ("email", "can_feature_email_detail_image", "email", ("can_view",)),
    ),
    "ads_meta_2026_09_25": (
        ("ads", "can_feature_ads_meta", "ads", ("can_view",)),
    ),
    "ads_connection_sheet_2026_09_25": (
        ("ads", "can_feature_ads_connection_sheet", "ads", ("can_view",)),
    ),
    "ads_connection_2026_09_25": (
        ("ads", "can_feature_ads_connection", "ads", ("can_view",)),
    ),
    "ads_cs_meta_2026_09_25": (
        ("ads", "can_feature_ads_cs_meta", "ads", ("can_view",)),
    ),
    "ads_cs_gallery_2026_09_25": (
        ("ads", "can_feature_ads_cs_gallery", "ads", ("can_view",)),
    ),
    "ads_cs_live_conversions_2026_09_25": (
        ("ads", "can_feature_ads_cs_live_conversions", "ads", ("can_view",)),
    ),
    "ads_cs_order_tracking_2026_09_25": (
        ("ads", "can_feature_ads_cs_order_tracking", "ads", ("can_view",)),
    ),
    "ads_columns_2026_09_25": (
        ("ads", "can_feature_ads_columns", "ads", ("can_view",)),
    ),
    "ads_hierarchy_2026_09_25": (
        ("ads", "can_feature_ads_hierarchy", "ads", ("can_view",)),
    ),
    "ads_preview_2026_09_25": (
        ("ads", "can_feature_ads_preview", "ads", ("can_view",)),
    ),
    "ads_export_campaigns_2026_09_25": (
        ("ads", "can_feature_ads_export_campaigns", "ads", ("can_view",)),
    ),
    "ads_export_adsets_2026_09_25": (
        ("ads", "can_feature_ads_export_adsets", "ads", ("can_view",)),
    ),
    "ads_export_ads_2026_09_25": (
        ("ads", "can_feature_ads_export_ads", "ads", ("can_view",)),
    ),
    "ads_refresh_2026_09_25": (
        ("ads", "can_feature_ads_refresh", "ads", ("can_view",)),
    ),
    "ads_conversions_summary_2026_09_25": (
        ("ads", "can_feature_ads_conversions_summary", "ads", ("can_view", "can_sub_view_ads_conversions",)),
    ),
    "ads_conversions_table_2026_09_25": (
        ("ads", "can_feature_ads_conversions_table", "ads", ("can_view", "can_sub_view_ads_conversions",)),
    ),
    "ads_conversions_refresh_2026_09_25": (
        ("ads", "can_feature_ads_conversions_refresh", "ads", ("can_view", "can_sub_view_ads_conversions",)),
    ),
    "ads_order_tracking_refresh_2026_09_25": (
        ("ads", "can_feature_ads_order_tracking_refresh", "ads", ("can_view", "can_sub_view_ads_order_tracking",)),
    ),
    "stylehub_styles_2026_09_25": (
        ("stylehub", "can_feature_sh_styles", "stylehub", ("can_view",)),
    ),
    "stylehub_history_2026_09_25": (
        ("stylehub", "can_feature_sh_history", "stylehub", ("can_view",)),
    ),
    "stylehub_viewer_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer", "stylehub", ("can_view",)),
    ),
    "stylehub_create_asset_2026_09_25": (
        ("stylehub", "can_feature_sh_create_asset", "stylehub", ("can_view",)),
    ),
    "stylehub_edit_style_2026_09_25": (
        ("stylehub", "can_feature_sh_edit_style", "stylehub", ("can_view",)),
    ),
    "stylehub_add_media_2026_09_25": (
        ("stylehub", "can_feature_sh_add_media", "stylehub", ("can_view",)),
    ),
    "stylehub_assign_task_2026_09_25": (
        ("stylehub", "can_feature_sh_assign_task", "stylehub", ("can_view",)),
    ),
    "stylehub_sync_shopify_2026_09_25": (
        ("stylehub", "can_feature_sh_sync_shopify", "stylehub", ("can_view",)),
    ),
    "stylehub_canva_2026_09_25": (
        ("stylehub", "can_feature_sh_canva", "stylehub", ("can_view",)),
    ),
    "stylehub_delete_2026_09_25": (
        ("stylehub", "can_feature_sh_delete", "stylehub", ("can_view",)),
    ),
    "stylehub_tools_2026_09_25": (
        ("stylehub", "can_feature_sh_tools", "stylehub", ("can_view",)),
    ),
    "stylehub_upload_progress_2026_09_25": (
        ("stylehub", "can_feature_sh_upload_progress", "stylehub", ("can_view",)),
    ),
    "stylehub_download_2026_09_25": (
        ("stylehub", "can_feature_sh_download", "stylehub", ("can_view",)),
    ),
    "stylehub_save_style_2026_09_25": (
        ("stylehub", "can_feature_sh_save_style", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_upload_media_2026_09_25": (
        ("stylehub", "can_feature_sh_upload_media", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_delete_assets_2026_09_25": (
        ("stylehub", "can_feature_sh_delete_assets", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_edit_vendor_2026_09_25": (
        ("stylehub", "can_feature_sh_edit_vendor", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_edit_asset_fields_2026_10_05": (
        ("stylehub", "can_feature_sh_edit_asset_fields", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_sync_shopify_run_2026_09_25": (
        ("stylehub", "can_feature_sh_sync_shopify_run", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_sync_vendors_2026_09_25": (
        ("stylehub", "can_feature_sh_sync_vendors", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_canva_send_2026_09_25": (
        ("stylehub", "can_feature_sh_canva_send", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_asset_tags_2026_09_25": (
        ("stylehub", "can_feature_sh_asset_tags", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_manage_tags_2026_09_25": (
        ("stylehub", "can_feature_sh_manage_tags", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_edit_tag_topics_2026_09_25": (
        ("stylehub", "can_feature_sh_edit_tag_topics", "stylehub", ("can_view", "can_edit",)),
    ),
    "stylehub_arrange_2026_09_25": (
        ("stylehub", "can_feature_sh_arrange", "stylehub", ("can_view",)),
    ),
    "stylehub_assign_submit_2026_09_25": (
        ("stylehub", "can_feature_sh_assign_submit", "drive", ("can_view", "can_edit",)),
        ("stylehub", "can_feature_sh_assign_submit", "task_tracker", ("can_view", "can_edit",)),
        ("stylehub", "can_feature_sh_assign_submit", "task_management", ("can_view", "can_edit",)),
    ),
    "stylehub_viewer_overview_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer_overview", "stylehub", ("can_view",)),
    ),
    "stylehub_viewer_images_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer_images", "stylehub", ("can_view",)),
    ),
    "stylehub_viewer_tags_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer_tags", "stylehub", ("can_view",)),
    ),
    "stylehub_viewer_image_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer_image", "stylehub", ("can_view",)),
    ),
    "stylehub_viewer_canva_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer_canva", "stylehub", ("can_view",)),
    ),
    "stylehub_viewer_tools_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer_tools", "stylehub", ("can_view",)),
    ),
    "stylehub_viewer_arrange_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer_arrange", "stylehub", ("can_view",)),
    ),
    "stylehub_viewer_copy_link_2026_09_25": (
        ("stylehub", "can_feature_sh_viewer_copy_link", "stylehub", ("can_view",)),
    ),
    "sop_detail_activity_local_2026_09_25": (
        ("sop", "can_feature_sop_detail_activity_local", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_activity_local", "tdo_sop", ("can_view",)),
    ),
    "sop_overview_2026_09_25": (
        ("sop", "can_feature_sop_overview", "sop", ("can_view",)),
        ("sop", "can_feature_sop_overview", "tdo_sop", ("can_view",)),
    ),
    "sop_connection_sheet_2026_09_25": (
        ("sop", "can_feature_sop_connection_sheet", "sop", ("can_view",)),
        ("sop", "can_feature_sop_connection_sheet", "tdo_sop", ("can_view",)),
    ),
    "sop_connection_2026_09_25": (
        ("sop", "can_feature_sop_connection", "sop", ("can_view",)),
        ("sop", "can_feature_sop_connection", "tdo_sop", ("can_view",)),
    ),
    "sop_all_departments_2026_09_25": (
        ("sop", "can_feature_sop_all_departments", "sop", ("can_view",)),
        ("sop", "can_feature_sop_all_departments", "tdo_sop", ("can_view",)),
    ),
    "sop_listings_2026_09_25": (
        ("sop", "can_feature_sop_listings", "sop", ("can_view",)),
        ("sop", "can_feature_sop_listings", "tdo_sop", ("can_view",)),
    ),
    "sop_wholesale_cs_2026_09_25": (
        ("sop", "can_feature_sop_wholesale_cs", "sop", ("can_view",)),
        ("sop", "can_feature_sop_wholesale_cs", "tdo_sop", ("can_view",)),
    ),
    "sop_first_overview_2026_09_25": (
        ("sop", "can_feature_sop_first_overview", "sop", ("can_view",)),
        ("sop", "can_feature_sop_first_overview", "tdo_sop", ("can_view",)),
    ),
    "sop_custom_tasks_2026_09_25": (
        ("sop", "can_feature_sop_custom_tasks", "sop", ("can_view",)),
        ("sop", "can_feature_sop_custom_tasks", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_customer_service_2026_09_25": (
        ("sop", "can_feature_sop_dept_customer_service", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_customer_service", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_ai_team_2026_09_25": (
        ("sop", "can_feature_sop_dept_ai_team", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_ai_team", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_content_2026_09_25": (
        ("sop", "can_feature_sop_dept_content", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_content", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_finance_2026_09_25": (
        ("sop", "can_feature_sop_dept_finance", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_finance", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_klaviyo_2026_09_25": (
        ("sop", "can_feature_sop_dept_klaviyo", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_klaviyo", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_marketing_2026_09_25": (
        ("sop", "can_feature_sop_dept_marketing", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_marketing", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_marketplaces_2026_09_25": (
        ("sop", "can_feature_sop_dept_marketplaces", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_marketplaces", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_operations_2026_09_25": (
        ("sop", "can_feature_sop_dept_operations", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_operations", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_remote_2026_09_25": (
        ("sop", "can_feature_sop_dept_remote", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_remote", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_returns_2026_09_25": (
        ("sop", "can_feature_sop_dept_returns", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_returns", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_reviews_2026_09_25": (
        ("sop", "can_feature_sop_dept_reviews", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_reviews", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_shipping_2026_09_25": (
        ("sop", "can_feature_sop_dept_shipping", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_shipping", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_social_media_2026_09_25": (
        ("sop", "can_feature_sop_dept_social_media", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_social_media", "tdo_sop", ("can_view",)),
    ),
    "sop_dept_w_list_2026_09_25": (
        ("sop", "can_feature_sop_dept_w_list", "sop", ("can_view",)),
        ("sop", "can_feature_sop_dept_w_list", "tdo_sop", ("can_view",)),
    ),
    "sop_columns_2026_09_25": (
        ("sop", "can_feature_sop_columns", "sop", ("can_view",)),
        ("sop", "can_feature_sop_columns", "tdo_sop", ("can_view",)),
    ),
    "sop_details_2026_09_25": (
        ("sop", "can_feature_sop_details", "sop", ("can_view",)),
        ("sop", "can_feature_sop_details", "tdo_sop", ("can_view",)),
    ),
    "sop_refresh_2026_09_25": (
        ("sop", "can_feature_sop_refresh", "sop", ("can_view",)),
        ("sop", "can_feature_sop_refresh", "tdo_sop", ("can_view",)),
    ),
    "sop_create_task_2026_09_25": (
        ("sop", "can_feature_sop_create_task", "tdo_sop", ("can_view", "can_edit",)),
    ),
    "sop_edit_rows_2026_09_25": (
        ("sop", "can_feature_sop_edit_rows", "tdo_sop", ("can_view", "can_edit",)),
    ),
    "sop_update_status_2026_09_25": (
        ("sop", "can_feature_sop_update_status", "sop", ("can_view",)),
        ("sop", "can_feature_sop_update_status", "tdo_sop", ("can_view",)),
    ),
    "sop_tools_2026_09_25": (
        ("sop", "can_feature_sop_tools", "sop", ("can_view",)),
        ("sop", "can_feature_sop_tools", "tdo_sop", ("can_view",)),
    ),
    "sop_custom_actions_2026_09_25": (
        ("sop", "can_feature_sop_custom_actions", "sop", ("can_view",)),
        ("sop", "can_feature_sop_custom_actions", "tdo_sop", ("can_view",)),
    ),
    "sop_custom_delete_2026_09_25": (
        ("sop", "can_feature_sop_custom_delete", "sop", ("can_view",)),
        ("sop", "can_feature_sop_custom_delete", "tdo_sop", ("can_view",)),
    ),
    "sop_arrange_2026_09_25": (
        ("sop", "can_feature_sop_arrange", "sop", ("can_view",)),
        ("sop", "can_feature_sop_arrange", "tdo_sop", ("can_view",)),
    ),
    "sop_tracker_ai_log_2026_09_25": (
        ("sop", "can_feature_sop_tracker_ai_log", "sop", ("can_view",)),
        ("sop", "can_feature_sop_tracker_ai_log", "tdo_sop", ("can_view",)),
    ),
    "sop_custom_all_2026_09_25": (
        ("sop", "can_feature_sop_custom_all", "sop", ("can_view",)),
        ("sop", "can_feature_sop_custom_all", "tdo_sop", ("can_view",)),
    ),
    "sop_custom_hourly_2026_09_25": (
        ("sop", "can_feature_sop_custom_hourly", "sop", ("can_view",)),
        ("sop", "can_feature_sop_custom_hourly", "tdo_sop", ("can_view",)),
    ),
    "sop_custom_custom_2026_09_25": (
        ("sop", "can_feature_sop_custom_custom", "sop", ("can_view",)),
        ("sop", "can_feature_sop_custom_custom", "tdo_sop", ("can_view",)),
    ),
    "sop_custom_repeated_2026_09_25": (
        ("sop", "can_feature_sop_custom_repeated", "sop", ("can_view",)),
        ("sop", "can_feature_sop_custom_repeated", "tdo_sop", ("can_view",)),
    ),
    "sop_custom_multi_2026_09_25": (
        ("sop", "can_feature_sop_custom_multi", "sop", ("can_view",)),
        ("sop", "can_feature_sop_custom_multi", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_overview_2026_09_25": (
        ("sop", "can_feature_sop_detail_overview", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_overview", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_info_2026_09_25": (
        ("sop", "can_feature_sop_detail_info", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_info", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_workflow_2026_09_25": (
        ("sop", "can_feature_sop_detail_workflow", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_workflow", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_activity_2026_09_25": (
        ("sop", "can_feature_sop_detail_activity", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_activity", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_history_2026_09_25": (
        ("sop", "can_feature_sop_detail_history", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_history", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_notes_2026_09_25": (
        ("sop", "can_feature_sop_detail_notes", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_notes", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_image_2026_09_25": (
        ("sop", "can_feature_sop_detail_image", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_image", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_description_2026_09_25": (
        ("sop", "can_feature_sop_detail_description", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_description", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_tickets_2026_09_25": (
        ("sop", "can_feature_sop_detail_tickets", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_tickets", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_settings_2026_09_25": (
        ("sop", "can_feature_sop_detail_settings", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_settings", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_tools_2026_09_25": (
        ("sop", "can_feature_sop_detail_tools", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_tools", "tdo_sop", ("can_view",)),
    ),
    "sop_detail_edit_2026_09_25": (
        ("sop", "can_feature_sop_detail_edit", "tdo_sop", ("can_view", "can_edit",)),
    ),
    "sop_detail_approve_2026_09_25": (
        ("sop", "can_feature_sop_detail_approve", "sop", ("can_view",)),
        ("sop", "can_feature_sop_detail_approve", "tdo_sop", ("can_view",)),
    ),
    "sop_workflow_actions_2026_09_25": (
        ("sop", "can_feature_sop_workflow_actions", "sop", ("can_view",)),
        ("sop", "can_feature_sop_workflow_actions", "tdo_sop", ("can_view",)),
    ),
    "sop_workflow_reassign_2026_09_25": (
        ("sop", "can_feature_sop_workflow_reassign", "sop", ("can_view",)),
        ("sop", "can_feature_sop_workflow_reassign", "tdo_sop", ("can_view",)),
    ),
    "returns_returns_2026_09_25": (
        ("returns", "can_feature_returns_returns", "returns", ("can_view",)),
    ),
    "returns_return_analysis_2026_09_25": (
        ("returns", "can_feature_returns_return_analysis", "returns", ("can_view",)),
    ),
    "returns_connection_sheet_2026_09_25": (
        ("returns", "can_feature_returns_connection_sheet", "returns", ("can_view",)),
    ),
    "returns_connections_2026_09_25": (
        ("returns", "can_feature_returns_connections", "returns", ("can_view",)),
    ),
    "returns_sync_2026_09_25": (
        ("returns", "can_feature_returns_sync", "returns", ("can_view", "can_edit",)),
        ("returns", "can_feature_returns_sync", "products", ("can_view", "can_edit",)),
    ),
    "returns_export_2026_09_25": (
        ("returns", "can_feature_returns_export", "returns", ("can_view",)),
    ),
    "returns_manual_edit_2026_09_25": (
        ("returns", "can_feature_returns_manual_edit", "returns", ("can_view", "can_sub_view_returns_manual_returns", "can_edit",)),
    ),
    "returns_manual_image_2026_09_25": (
        ("returns", "can_feature_returns_manual_image", "returns", ("can_view", "can_sub_view_returns_manual_returns",)),
    ),
    "returns_manual_columns_2026_09_25": (
        ("returns", "can_feature_returns_manual_columns", "returns", ("can_view", "can_sub_view_returns_manual_returns",)),
    ),
    "returns_manual_refresh_2026_09_25": (
        ("returns", "can_feature_returns_manual_refresh", "returns", ("can_view", "can_sub_view_returns_manual_returns",)),
    ),
    "returns_redo_image_2026_09_25": (
        ("returns", "can_feature_returns_redo_image", "returns", ("can_view", "can_sub_view_returns_returns_redo",)),
    ),
    "returns_redo_columns_2026_09_25": (
        ("returns", "can_feature_returns_redo_columns", "returns", ("can_view", "can_sub_view_returns_returns_redo",)),
    ),
    "returns_redo_export_2026_09_25": (
        ("returns", "can_feature_returns_redo_export", "returns", ("can_view", "can_sub_view_returns_returns_redo",)),
    ),
    "returns_analysis_details_2026_09_25": (
        ("returns", "can_feature_returns_analysis_details", "returns", ("can_view",)),
    ),
    "returns_analysis_image_2026_09_25": (
        ("returns", "can_feature_returns_analysis_image", "returns", ("can_view",)),
    ),
    "returns_analysis_columns_2026_09_25": (
        ("returns", "can_feature_returns_analysis_columns", "returns", ("can_view",)),
    ),
    "returns_analysis_export_2026_09_25": (
        ("returns", "can_feature_returns_analysis_export", "returns", ("can_view",)),
    ),
    "returns_analysis_refresh_2026_09_25": (
        ("returns", "can_feature_returns_analysis_refresh", "returns", ("can_view",)),
    ),
    "returns_analysis_assign_2026_09_25": (
        ("returns", "can_feature_returns_analysis_assign", "returns", ("can_view",)),
    ),
    "designer_option2_2026_09_25": (
        ("designer", "can_feature_des_option2", "designer", ("can_view", "can_sub_view_designer_option1",)),
    ),
    "designer_images_sheet_2026_09_25": (
        ("designer", "can_feature_des_images_sheet", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_images_drive_2026_09_25": (
        ("designer", "can_feature_des_images_drive", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_images_root_2026_09_25": (
        ("designer", "can_feature_des_images_root", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_image_editor_2026_09_25": (
        ("designer", "can_feature_des_image_editor", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_editor_properties_2026_09_25": (
        ("designer", "can_feature_des_editor_properties", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_editor_layers_2026_09_25": (
        ("designer", "can_feature_des_editor_layers", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_image_upload_2026_09_25": (
        ("designer", "can_feature_des_image_upload", "designer", ("can_view", "can_sub_view_designer_images", "can_edit",)),
    ),
    "designer_drive_upload_2026_09_25": (
        ("designer", "can_feature_des_drive_upload", "drive", ("can_view", "can_edit",)),
    ),
    "designer_image_refresh_2026_09_25": (
        ("designer", "can_feature_des_image_refresh", "designer", ("can_view", "can_sub_view_designer_images", "can_edit",)),
    ),
    "designer_drive_delete_2026_09_25": (
        ("designer", "can_feature_des_drive_delete", "drive", ("can_view", "can_edit",)),
    ),
    "designer_drive_folders_2026_09_25": (
        ("designer", "can_feature_des_drive_folders", "drive", ("can_view", "can_edit",)),
    ),
    "designer_drive_connections_2026_09_25": (
        ("designer", "can_feature_des_drive_connections", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_edit_drive_connections_2026_09_25": (
        ("designer", "can_feature_des_edit_drive_connections", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_google_account_2026_09_25": (
        ("designer", "can_feature_des_google_account", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_image_download_2026_09_25": (
        ("designer", "can_feature_des_image_download", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_image_save_2026_09_25": (
        ("designer", "can_feature_des_image_save", "drive", ("can_view", "can_edit",)),
    ),
    "designer_image_replace_2026_09_25": (
        ("designer", "can_feature_des_image_replace", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_image_pipeline_2026_09_25": (
        ("designer", "can_feature_des_image_pipeline", "drive", ("can_view", "can_edit",)),
        ("designer", "can_feature_des_image_pipeline", "task_tracker", ("can_view", "can_edit",)),
        ("designer", "can_feature_des_image_pipeline", "task_management", ("can_view", "can_edit",)),
    ),
    "designer_image_assign_2026_09_25": (
        ("designer", "can_feature_des_image_assign", "designer", ("can_view", "can_sub_view_designer_images",)),
    ),
    "designer_o1_overview_2026_09_25": (
        ("designer", "can_feature_des_o1_overview", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o1_info_2026_09_25": (
        ("designer", "can_feature_des_o1_info", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o1_planning_2026_09_25": (
        ("designer", "can_feature_des_o1_planning", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o1_result_2026_09_25": (
        ("designer", "can_feature_des_o1_result", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o1_info_template_2026_09_25": (
        ("designer", "can_feature_des_o1_info_template", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o1_custom_tools_2026_09_25": (
        ("designer", "can_feature_des_o1_custom_tools", "designer", ("can_view", "can_sub_view_designer_option1",)),
    ),
    "designer_o1_edit_form_2026_09_25": (
        ("designer", "can_feature_des_o1_edit_form", "designer", ("can_view", "can_sub_view_designer_option1",)),
    ),
    "designer_o1_arrange_2026_09_25": (
        ("designer", "can_feature_des_o1_arrange", "designer", ("can_view", "can_sub_view_designer_option1", "can_edit",)),
    ),
    "designer_o1_media_picker_2026_09_25": (
        ("designer", "can_feature_des_o1_media_picker", "designer", ("can_view", "can_sub_view_designer_option1",)),
    ),
    "designer_o1_asset_menu_2026_09_25": (
        ("designer", "can_feature_des_o1_asset_menu", "designer", ("can_view", "can_sub_view_designer_option1",)),
    ),
    "designer_o1_prompt_instructions_2026_09_25": (
        ("designer", "can_feature_des_o1_prompt_instructions", "designer", ("can_view", "can_sub_view_designer_option1",)),
    ),
    "designer_o1_template_setup_2026_09_25": (
        ("designer", "can_feature_des_o1_template_setup", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_workspace_2026_09_25": (
        ("designer", "can_feature_des_o2_workspace", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_overview_2026_09_25": (
        ("designer", "can_feature_des_o2_overview", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_info_2026_09_25": (
        ("designer", "can_feature_des_o2_info", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_planning_2026_09_25": (
        ("designer", "can_feature_des_o2_planning", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_result_2026_09_25": (
        ("designer", "can_feature_des_o2_result", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_info_template_2026_09_25": (
        ("designer", "can_feature_des_o2_info_template", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_custom_tools_2026_09_25": (
        ("designer", "can_feature_des_o2_custom_tools", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_edit_form_2026_09_25": (
        ("designer", "can_feature_des_o2_edit_form", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details", "can_edit",)),
    ),
    "designer_o2_arrange_2026_09_25": (
        ("designer", "can_feature_des_o2_arrange", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details", "can_edit",)),
    ),
    "designer_o2_media_picker_2026_09_25": (
        ("designer", "can_feature_des_o2_media_picker", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_asset_menu_2026_09_25": (
        ("designer", "can_feature_des_o2_asset_menu", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_prompt_instructions_2026_09_25": (
        ("designer", "can_feature_des_o2_prompt_instructions", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "designer_o2_template_setup_2026_09_25": (
        ("designer", "can_feature_des_o2_template_setup", "designer", ("can_view", "can_sub_view_designer_option1", "can_sub_edit_details",)),
    ),
    "customer_service_features_2026_09_24": (
        ("customer_service", "can_feature_cs_connection_sheet", "customer_service", "can_view"),
        ("customer_service", "can_feature_cs_connection", "customer_service", "can_view"),
        ("customer_service", "can_feature_cs_issues_edit", "customer_service", "can_edit"),
        ("customer_service", "can_feature_cs_chargeback_case", "chargeback_risk", "can_view"),
        ("customer_service", "can_feature_cs_chargeback_actions", "chargeback_risk", "can_edit"),
    ),
    "w_list_features_2026_09_24": (
        ("w_list", "can_feature_wl_first_overview", "w_list", "can_view"),
        ("w_list", "can_feature_wl_leads", "w_list", "can_view"),
        ("w_list", "can_feature_wl_lead_popup", "w_list", "can_sub_edit_details"),
        ("w_list", "can_feature_wl_leads_edit", "w_list", "can_edit"),
        ("w_list", "can_feature_wl_connection_sheet", "w_list", "can_view"),
        ("w_list", "can_feature_wl_connections", "w_list", "can_view"),
    ),
    "products_all_2026_09_25": (
        ("products", "can_feature_products_all", "products", ("can_view",)),
    ),
    "products_price_panel_2026_11_04": (
        ("products", "can_feature_products_price", "products", ("can_view", "can_sub_edit_push_view_price")),
        ("products", "can_feature_products_edit_price", "products", ("can_view", "can_edit", "can_sub_edit_push_view_price", "can_sub_edit_push_edit_price")),
    ),
    "products_product_feed_audit_2026_10_05": (
        ("products", "can_feature_products_product_feed_audit", "products", ("can_view",)),
    ),
    "products_product_feed_audit_run_2026_10_05": (
        ("products", "can_feature_products_product_feed_audit_run", "products", ("can_view", "can_edit")),
    ),
    "products_connection_sheet_2026_09_25": (
        ("products", "can_feature_products_connection_sheet", "products", ("can_view",)),
    ),
    "products_connection_2026_09_25": (
        ("products", "can_feature_products_connection", "products", ("can_view",)),
    ),
    "products_image_2026_09_25": (
        ("products", "can_feature_products_image", "products", ("can_view",)),
    ),
    "products_gmc_approval_2026_09_25": (
        ("products", "can_feature_products_gmc_approval", "products", ("can_view",)),
    ),
    "products_export_2026_09_25": (
        ("products", "can_feature_products_export", "products", ("can_view",)),
    ),
    "products_live_inventory_2026_09_25": (
        ("products", "can_feature_products_live_inventory", "products", ("can_view",)),
    ),
    "products_live_labels_2026_09_25": (
        ("products", "can_feature_products_live_labels", "products", ("can_view",)),
    ),
    "products_sync_products_2026_09_25": (
        ("products", "can_feature_products_sync_products", "products", ("can_view",)),
    ),
    "products_work_2026_09_25": (
        ("products", "can_feature_products_work", "products", ("can_view",)),
    ),
    "products_internal_tags_2026_09_25": (
        ("products", "can_feature_products_internal_tags", "products", ("can_view", "can_sub_edit_details",)),
        ("products", "can_feature_products_internal_tags", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_sheet_note_2026_09_25": (
        ("products", "can_feature_products_sheet_note", "products", ("can_view", "can_sub_edit_details",)),
        ("products", "can_feature_products_sheet_note", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_return_details_2026_09_25": (
        ("products", "can_feature_products_return_details", "products", ("can_view", "can_sub_edit_details",)),
        ("products", "can_feature_products_return_details", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_variant_tracker_2026_09_25": (
        ("products", "can_feature_products_variant_tracker", "products", ("can_view", "can_sub_edit_details",)),
        ("products", "can_feature_products_variant_tracker", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_task_tracker_2026_09_25": (
        ("products", "can_feature_products_task_tracker", "products", ("can_view", "can_sub_edit_details",)),
        ("products", "can_feature_products_task_tracker", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_comparison_2026_09_25": (
        ("products", "can_feature_products_comparison", "products", ("can_view", "can_sub_edit_details",)),
        ("products", "can_feature_products_comparison", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_edit_internal_tags_2026_09_25": (
        ("products", "can_feature_products_edit_internal_tags", "products", ("can_view", "can_edit", "can_sub_edit_details",)),
        ("products", "can_feature_products_edit_internal_tags", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_edit_sheet_note_2026_09_25": (
        ("products", "can_feature_products_edit_sheet_note", "products", ("can_view", "can_edit", "can_sub_edit_details",)),
        ("products", "can_feature_products_edit_sheet_note", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_sync_variants_2026_09_25": (
        ("products", "can_feature_products_sync_variants", "products", ("can_view", "can_edit", "can_sub_edit_details",)),
        ("products", "can_feature_products_sync_variants", "products", ("can_view", "can_edit", "can_sub_edit_push",)),
    ),
    "products_edit_tag_management_2026_09_25": (
        ("products", "can_feature_products_edit_tag_management", "products", ("can_view", "can_edit",)),
    ),
    "products_work_actions_2026_09_25": (
        ("products", "can_feature_products_work_actions", "products", ("can_view", "can_edit",)),
    ),
    "products_push_history_2026_09_25": (
        ("products", "can_feature_products_push_history", "shopify_push", ("can_view",)),
    ),
    "products_sync_push_history_2026_09_25": (
        ("products", "can_feature_products_sync_push_history", "shopify_push", ("can_view", "can_edit",)),
    ),
    "product_errors_vendor_tracker_2026_09_25": (
        ("product_errors", "can_feature_pe_vendor_tracker", "product_errors", ("can_view",)),
    ),
    "product_errors_incoming_2026_09_25": (
        ("product_errors", "can_feature_pe_incoming", "product_errors", ("can_view",)),
    ),
    "product_errors_missing_2026_09_25": (
        ("product_errors", "can_feature_pe_missing", "product_errors", ("can_view",)),
    ),
    "product_errors_listing_health_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_health", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_connection_sheet_2026_09_25": (
        ("product_errors", "can_feature_pe_connection_sheet", "product_errors", ("can_view",)),
    ),
    "product_errors_connections_2026_09_25": (
        ("product_errors", "can_feature_pe_connections", "product_errors", ("can_view",)),
    ),
    "product_errors_vendor_details_2026_09_25": (
        ("product_errors", "can_feature_pe_vendor_details", "product_errors", ("can_view",)),
    ),
    "product_errors_vendor_followup_2026_09_25": (
        ("product_errors", "can_feature_pe_vendor_followup", "product_errors", ("can_view",)),
    ),
    "product_errors_vendor_visibility_2026_09_25": (
        ("product_errors", "can_feature_pe_vendor_visibility", "product_errors", ("can_view",)),
    ),
    "product_errors_vendor_sync_2026_09_25": (
        ("product_errors", "can_feature_pe_vendor_sync", "product_errors", ("can_view",)),
    ),
    "product_errors_incoming_details_2026_09_25": (
        ("product_errors", "can_feature_pe_incoming_details", "product_errors", ("can_view",)),
    ),
    "product_errors_incoming_create_2026_09_25": (
        ("product_errors", "can_feature_pe_incoming_create", "product_errors", ("can_view",)),
    ),
    "product_errors_incoming_edit_2026_09_25": (
        ("product_errors", "can_feature_pe_incoming_edit", "product_errors", ("can_view",)),
    ),
    "product_errors_incoming_operator_2026_09_25": (
        ("product_errors", "can_feature_pe_incoming_operator", "product_errors", ("can_view",)),
    ),
    "product_errors_incoming_manager_2026_09_25": (
        ("product_errors", "can_feature_pe_incoming_manager", "product_errors", ("can_view",)),
    ),
    "product_errors_incoming_me_2026_09_25": (
        ("product_errors", "can_feature_pe_incoming_me", "product_errors", ("can_view",)),
    ),
    "product_errors_listing_health_details_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_health_details", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_listing_health_fix_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_health_fix", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_listing_health_gmc_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_health_gmc", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_listing_health_assignment_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_health_assignment", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_listing_health_assign_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_health_assign", "product_errors", ("can_view", "can_sub_view_product_errors_listing", "can_edit",)),
        ("product_errors", "can_feature_pe_listing_health_assign", "products", ("can_view", "can_edit", "can_sub_view_products_issues",)),
    ),
    "product_errors_listing_health_refresh_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_health_refresh", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_missing_details_2026_09_25": (
        ("product_errors", "can_feature_pe_missing_details", "product_errors", ("can_view",)),
    ),
    "product_errors_missing_sync_2026_09_25": (
        ("product_errors", "can_feature_pe_missing_sync", "product_errors", ("can_view", "can_edit",)),
        ("product_errors", "can_feature_pe_missing_sync", "products", ("can_view", "can_edit",)),
    ),
    "product_errors_missing_resolve_2026_09_25": (
        ("product_errors", "can_feature_pe_missing_resolve", "product_errors", ("can_view", "can_edit",)),
        ("product_errors", "can_feature_pe_missing_resolve", "products", ("can_view", "can_edit",)),
    ),
    "product_errors_missing_sources_2026_09_25": (
        ("product_errors", "can_feature_pe_missing_sources", "product_errors", ("can_view",)),
    ),
    "product_errors_missing_export_2026_09_25": (
        ("product_errors", "can_feature_pe_missing_export", "product_errors", ("can_view",)),
    ),
    "product_errors_listing_overview_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_overview", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_listing_connections_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_connections", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_listing_details_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_details", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_listing_refresh_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_refresh", "product_errors", ("can_view", "can_sub_view_product_errors_listing",)),
    ),
    "product_errors_listing_sync_2026_09_25": (
        ("product_errors", "can_feature_pe_listing_sync", "product_errors", ("can_view", "can_sub_view_product_errors_listing", "can_edit",)),
        ("product_errors", "can_feature_pe_listing_sync", "products", ("can_view", "can_edit",)),
    ),
    "product_errors_oos_overview_2026_09_25": (
        ("product_errors", "can_feature_pe_oos_overview", "product_errors", ("can_view", "can_sub_view_product_errors_oos",)),
    ),
    "product_errors_oos_details_2026_09_25": (
        ("product_errors", "can_feature_pe_oos_details", "product_errors", ("can_view", "can_sub_view_product_errors_oos",)),
    ),
    "product_errors_oos_connections_2026_09_25": (
        ("product_errors", "can_feature_pe_oos_connections", "product_errors", ("can_view", "can_sub_view_product_errors_oos",)),
    ),
    "product_errors_oos_image_2026_09_25": (
        ("product_errors", "can_feature_pe_oos_image", "product_errors", ("can_view", "can_sub_view_product_errors_oos",)),
    ),
    "product_errors_oos_refresh_2026_09_25": (
        ("product_errors", "can_feature_pe_oos_refresh", "product_errors", ("can_view", "can_sub_view_product_errors_oos",)),
    ),
    "social_media_features_2026_09_25": (
        ("social_media", "can_feature_social_media_instagram", "social_media", ("can_view",)),
        ("social_media", "can_feature_social_media_gallery", "social_media", ("can_view",)),
        ("social_media", "can_feature_social_media_leads", "social_media", ("can_view",)),
    ),
    "content_features_2026_09_25": (
        ("content", "can_feature_content_connection_sheet", "content", "can_view"),
        ("content", "can_feature_content_connection", "content", "can_view"),
        ("content", "can_feature_content_pageviews", "content", "can_view"),
        ("content", "can_feature_content_revenue_orders", "content", "can_view"),
        ("content", "can_feature_content_image", "content", "can_view"),
    ),
    "seo_features_2026_09_25": (
        ("seo", "can_feature_seo_connection_sheet", "seo", "can_view"),
        ("seo", "can_feature_seo_connections", "seo", "can_view"),
        ("seo", "can_feature_seo_technical_audit", "seo", "can_view"),
        ("seo", "can_feature_seo_page_reports", "seo", "can_view"),
        ("seo", "can_feature_seo_404_errors", "seo", "can_view"),
        ("seo", "can_feature_seo_image_preview", "seo", "can_view"),
        ("seo", "can_feature_seo_assign_task", "seo", "can_view"),
    ),
    "dropship_checker_features_2026_09_25": (
        ("dropship_checker", "can_feature_dropship_connection", "dropship_checker", "can_view"),
        ("dropship_checker", "can_feature_dropship_connections", "dropship_checker", "can_view"),
        ("dropship_checker", "can_feature_dropship_row_details", "dropship_checker", "can_view"),
        ("dropship_checker", "can_feature_dropship_edit_sheet", "dropship_checker", ("can_view", "can_edit")),
    ),
    "viktor_logs_features_2026_09_25": (
        ("viktor_logs", "can_feature_viktor_history", "viktor_logs", "can_view"),
        ("viktor_logs", "can_feature_viktor_prompt_history", "viktor_logs", "can_view"),
        ("viktor_logs", "can_feature_viktor_listing_queue", "viktor_logs", "can_view"),
        ("viktor_logs", "can_feature_viktor_chat", "viktor_logs", "can_view"),
        ("viktor_logs", "can_feature_viktor_workflow_details", "viktor_logs", "can_view"),
        ("viktor_logs", "can_feature_viktor_history_details", "viktor_logs", "can_view"),
        ("viktor_logs", "can_feature_viktor_prompt_history_details", "viktor_logs", "can_view"),
        ("viktor_logs", "can_feature_viktor_run", "viktor_logs", ("can_view", "can_edit")),
        ("viktor_logs", "can_feature_viktor_new_task", "viktor_logs", ("can_view", "can_edit")),
    ),
    "viktor_vendor_coverage_2026_10_08": (
        ("viktor_logs", "can_feature_viktor_vendor_coverage", "viktor_logs", "can_view"),
    ),
}


def apply_feature_grant_migrations(conn) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS dashboard_feature_migrations (
            name TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    """)
    columns = {row[1] for row in conn.execute("PRAGMA table_info(visibility_rules)")}
    if not {"user_id", "section", "can_view", "can_edit", "can_sub_edit_details"} <= columns:
        return  # identity schema not ready; run on a later startup instead of marking done
    try:
        # Resolve like record_audit does: across main and attached databases (app_data holds audit_logs).
        conn.execute("SELECT 1 FROM audit_logs LIMIT 0")
    except sqlite3.OperationalError:
        return  # grants are always audited; wait until the audit table exists
    done = {row[0] for row in conn.execute("SELECT name FROM dashboard_feature_migrations")}
    for name, (new_section, source_section) in SECTION_SPLIT_MIGRATIONS.items():
        if name in done:
            continue
        # Copy the whole row (View, Edit and sub-flags) so nobody gains or loses access on the day of the split.
        copy_columns = ", ".join(sorted(columns - {"id", "user_id", "section"}))
        copied = conn.execute(f"""
            INSERT INTO visibility_rules (user_id, section, {copy_columns})
            SELECT user_id, ?, {copy_columns} FROM visibility_rules source
            WHERE source.section = ? AND NOT EXISTS (
                SELECT 1 FROM visibility_rules existing WHERE existing.user_id = source.user_id AND existing.section = ?)
        """, (new_section, source_section, new_section)).rowcount
        conn.execute("INSERT INTO dashboard_feature_migrations (name) VALUES (?)", (name,))
        record_audit(
            user={"id": None, "role": "system"}, action="schema.dashboard_section_split",
            resource_type="dashboard_feature_migration", resource_id=name,
            old_value=None, new_value={"section": new_section, "copied_from": source_section, "rows_added": copied},
            reason="A dashboard got its own access section; keep everyone's existing access", conn=conn,
        )
    for name, section in SECTION_OPEN_TO_ALL_MIGRATIONS.items():
        if name in done:
            continue
        # Everyone could open it until now, so everyone keeps it; stored zeros were never used.
        granted = conn.execute("""
            INSERT INTO visibility_rules (user_id, section, can_view, can_edit)
            SELECT id, ?, 1, 1 FROM users_data WHERE role != 'admin'
            ON CONFLICT(user_id, section) DO UPDATE SET can_view = 1, can_edit = 1
        """, (section,)).rowcount
        conn.execute("INSERT INTO dashboard_feature_migrations (name) VALUES (?)", (name,))
        record_audit(
            user={"id": None, "role": "system"}, action="schema.dashboard_section_opened",
            resource_type="dashboard_feature_migration", resource_id=name,
            old_value=None, new_value={"section": section, "users_granted": granted},
            reason="Dashboard moved from open-to-all to its own access switch; keep everyone's access", conn=conn,
        )
    for name, rules in FEATURE_GRANT_MIGRATIONS.items():
        if name in done:
            continue
        required_columns = {
            column
            for _, _, _, source in rules
            for column in ((source,) if isinstance(source, str) else source)
        }
        if not required_columns <= set(VISIBILITY_FIELDS):
            raise ValueError(f"Unsupported migration source columns: {required_columns - set(VISIBILITY_FIELDS)}")
        if not required_columns <= columns:
            continue  # Do not mark a migration done before its legacy schema exists.
        granted = 0
        for section, key, source_section, source in rules:
            source_columns = (source,) if isinstance(source, str) else source
            if not source_columns:
                raise ValueError(f"Migration source cannot be empty: {name}")
            predicate = " AND ".join(f"{column} = 1" for column in source_columns)
            granted += conn.execute(f"""
                INSERT OR IGNORE INTO user_dashboard_feature_grants (user_id, section, feature_key, allowed)
                SELECT user_id, ?, ?, 1 FROM visibility_rules WHERE section = ? AND {predicate}
            """, (section, key, source_section)).rowcount
        conn.execute("INSERT INTO dashboard_feature_migrations (name) VALUES (?)", (name,))
        record_audit(
            user={"id": None, "role": "system"}, action="schema.dashboard_feature_grants",
            resource_type="dashboard_feature_migration", resource_id=name,
            old_value=None, new_value={"grants_added": granted},
            reason="Keep existing access when new per-person dashboard keys are registered", conn=conn,
        )
    auto_grant_new_features(conn)


def auto_grant_new_features(conn, catalog_dashboards: list[dict] | None = None) -> None:
    """Grant features added to the catalogue after launch, so a new tab or popup
    never disappears for people who can already use its dashboard.

    The first run only records the current keys (named migrations own those).
    Afterwards each unseen key is granted once: view features to users with the
    section's View, edit features to users with View and Edit. Keys declared
    with "default": "off", or owned by a named migration, are recorded only.
    """
    conn.execute("""
        CREATE TABLE IF NOT EXISTS dashboard_feature_registry (
            section TEXT NOT NULL,
            feature_key TEXT NOT NULL,
            first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (section, feature_key)
        )
    """)
    from dashboard_catalog import CATALOG
    catalogue = features_by_section(catalog_dashboards if catalog_dashboards is not None else CATALOG["dashboards"])
    current = {(section, feature["key"]): feature for section, features in catalogue.items() if section for feature in features}
    seen = {(row[0], row[1]) for row in conn.execute("SELECT section, feature_key FROM dashboard_feature_registry")}
    first_run = not seen
    owned = {key for rules in FEATURE_GRANT_MIGRATIONS.values() for _, key, _, _ in rules}
    for (section, key), feature in current.items():
        if (section, key) in seen:
            continue
        granted = 0
        if not first_run and key not in owned and feature.get("default", "on") == "on":
            predicate = "can_view = 1 AND can_edit = 1" if feature["access"] == "edit" else "can_view = 1"
            granted = conn.execute(f"""
                INSERT OR IGNORE INTO user_dashboard_feature_grants (user_id, section, feature_key, allowed)
                SELECT user_id, ?, ?, 1 FROM visibility_rules WHERE section = ? AND {predicate}
            """, (section, key, section)).rowcount
            record_audit(
                user={"id": None, "role": "system"}, action="schema.dashboard_feature_auto_grant",
                resource_type="dashboard_feature", resource_id=f"{section}.{key}",
                old_value=None, new_value={"grants_added": granted, "access": feature["access"]},
                reason="New dashboard feature granted to people who can already use its dashboard", conn=conn,
            )
        conn.execute("INSERT INTO dashboard_feature_registry (section, feature_key) VALUES (?, ?)", (section, key))


def _feature_view_sections(dashboards: list[dict]) -> dict[str, list[str]]:
    sources: dict[str, set[str]] = {}
    for item in dashboards:
        if item.get("features") and item.get("section"):
            section = item["section"]
            sources.setdefault(section, {section}).update(item.get("access_sections", []))
    return {section: sorted(names) for section, names in sources.items() if len(names) > 1}


def permission_catalog_snapshot(conn=None, *, attached=False) -> dict:
    dashboards = menu_snapshot(conn, attached=attached)["dashboards"]
    sections = permission_sections(dashboards)
    features = features_by_section(dashboards)
    view_fields = {}
    for section in sections:
        fields = [*SECTION_VIEW_FIELDS.get(section, ()), *[
            feature["key"] for feature in features.get(section, []) if feature["access"] == "view"
        ]]
        if fields:
            view_fields[section] = fields
    return {"sections": list(sections), "view_fields": view_fields, "features": features,
            "feature_view_sections": _feature_view_sections(dashboards)}


def read_feature_grants(conn, user_ids=None) -> dict[tuple[int, str], dict[str, bool]]:
    params = sorted(set(user_ids)) if user_ids is not None else None
    if params == []:
        return {}
    query = "SELECT user_id, section, feature_key, allowed FROM user_dashboard_feature_grants"
    if params is not None:
        query += " WHERE user_id IN (" + ",".join("?" for _ in params) + ")"
    grants: dict[tuple[int, str], dict[str, bool]] = {}
    for row in conn.execute(query, params or []):
        grants.setdefault((row["user_id"], row["section"]), {})[row["feature_key"]] = bool(row["allowed"])
    return grants


def write_feature_grants(conn, user_id: int, section: str, flags: dict, features: list[dict]) -> None:
    conn.executemany("""
        INSERT INTO user_dashboard_feature_grants (user_id, section, feature_key, allowed)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, section, feature_key) DO UPDATE SET allowed = excluded.allowed
    """, [(user_id, section, feature["key"], int(flags[feature["key"]])) for feature in features])


def enforce_dashboard_feature(user: dict, section: str, key: str, *, require_dashboard_enabled: bool = True) -> None:
    # Independent templates reuse saved grants without depending on the host's
    # Menu switch. Removed modules and missing feature parents still fail closed.
    require_connection_sheet_feature(key)
    dashboards = menu_snapshot()["dashboards"]
    available = {
        feature["key"]: feature
        for item in dashboards
        if item.get("section") == section and (item["enabled"] or not require_dashboard_enabled)
        and (not item["admin_only"] or user["role"] == "admin")
        for feature in item.get("features", [])
    }
    # A missing parent remains unavailable, including to administrators.
    current, visited = key, set()
    while True:
        require_connection_sheet_feature(current)
        if current not in available or current in visited:
            raise HTTPException(status_code=403, detail="This dashboard feature is unavailable")
        visited.add(current)
        current = available[current].get("parent_key")
        if not current:
            break
    if user["role"] == "admin":
        return
    features = features_by_section(dashboards).get(section, [])
    view_sections = _feature_view_sections(dashboards).get(section, [section])
    with get_user_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM visibility_rules WHERE user_id = ? AND section IN ({','.join('?' for _ in view_sections)})",
            (user["id"], *view_sections),
        ).fetchall()
        row = next((row for row in rows if row["section"] == section), None)
        grants = read_feature_grants(conn, [user["id"]]).get((user["id"], section), {})
    flags = normalize_section_permissions(section, {**(dict(row) if row else {}), **grants}, features,
                                          feature_view_allowed=any(bool(row["can_view"]) for row in rows))
    if not flags.get(key, False):
        raise HTTPException(status_code=403, detail="Access denied for this dashboard feature")
