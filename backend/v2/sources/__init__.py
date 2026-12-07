"""Registry of v2 page sources. Add a page by importing its SOURCE here."""

from v2.contract import Source
from v2.sources import ads, board, bookkeeping, buying, dev_audit, content, sales, template_sample, audit_template_sample, customer_service, email_marketing, factory_orders, pick_desk_page, tasks_page, wholesale, orders_desk, products_master, seo

SOURCES: dict[str, Source] = {s.key: s for s in (email_marketing.SOURCE, products_master.SOURCE, orders_desk.SOURCE, seo.SOURCE, customer_service.SOURCE, factory_orders.SOURCE, wholesale.SOURCE, tasks_page.SOURCE, pick_desk_page.SOURCE, bookkeeping.SOURCE, sales.SOURCE, buying.SOURCE, board.SOURCE, ads.SOURCE, dev_audit.SOURCE, content.SOURCE, template_sample.SOURCE, audit_template_sample.SOURCE)}
