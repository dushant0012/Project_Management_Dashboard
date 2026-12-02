"""What the Products dashboard actually LISTS.

Membership of the `dashboard` table is not the same thing as appearing on the
Products page, and the difference matters to anything linking INTO it: a link to
a row the page filters out lands on "No products found".

Two rules do that filtering:
  * a leading "#" marks a scratch or sample row, never a real style;
  * a row present ONLY on Faire is not a Master Product here — it carries no
    TDO/WDO/KOS/IM product id, store link or live status, and only Faire ones.

This module holds nothing else on purpose. The predicate is read both by
`routes/products.py`, which serves the page, and by `services/style_stock.py`,
which decides which styles the W List may make clickable. A service importing a
route to get it would be the wrong way round — and would drag FastAPI into a
background index build — so the shared fact lives here, below both of them.

One definition, two readers. A second copy would drift, and the symptom of that
drift is a link that goes nowhere.

WHY IT IS BUILT, NOT WRITTEN OUT
--------------------------------
`dashboard` has gained columns over time — `faire_im_*` are recent — and not
every copy of data.db has caught up. A predicate naming a column the file does
not have is not a slightly-wrong filter: SQLite refuses the whole statement, so
the page returns NOTHING and the styles index marks NOTHING clickable. That is
exactly what a development copy one sync behind produced.

So the terms are declared as data and assembled against the columns the table
actually has. A missing column drops its own term and nothing else.
"""

from __future__ import annotations

import sqlite3

# A row counts as "present on a real store" if any of these says so.
_STORE_PRESENCE_IDS = ("tdo_product_id", "wdo_product_id", "kos_product_id", "im_product_id")
_STORE_PRESENCE_LINKS = ("tdo_store_link", "wdo_store_link", "kos_store_link", "im_store_link")
_STORE_PRESENCE_STATUSES = ("tdo_status", "wdo_status", "kos_status", "im_status")
_STORE_LIVE_VALUES = ("ACTIVE", "DRAFT")

# ...and as "present on Faire" if any of these does.
_FAIRE_IDS = ("faire_product_id", "faire_im_product_id")
_FAIRE_LINKS = ("faire_store_link", "faire_im_store_link")
_FAIRE_STATUSES = ("faire_status", "faire_im_status")
_FAIRE_LIVE_VALUES = ("PUBLISHED", "ACTIVE", "DRAFT")


def _id_term(column: str) -> str:
    return f"COALESCE(NULLIF(TRIM(CAST({column} AS TEXT)), ''), '') <> ''"


def _link_term(column: str) -> str:
    return f"COALESCE(NULLIF(TRIM(COALESCE({column}, '')), ''), '') <> ''"


def _status_term(column: str, values: tuple[str, ...]) -> str:
    listed = ", ".join(f"'{value}'" for value in values)
    return f"UPPER(TRIM(COALESCE({column}, ''))) IN ({listed})"


def _any_of(terms: list[str]) -> str:
    """An OR group, or a constant when nothing in it exists on this table.

    `0=1` — "no evidence of presence" — is the right reading of a group whose
    every column is absent, and it keeps the surrounding boolean algebra intact
    instead of leaving a dangling AND.
    """
    return "(" + "\n            OR ".join(terms) + ")" if terms else "(0 = 1)"


def dashboard_columns(conn: sqlite3.Connection) -> set[str]:
    """The `dashboard` table's real columns, lower-cased."""
    try:
        return {str(row[1]).lower() for row in conn.execute("PRAGMA table_info(dashboard)")}
    except sqlite3.Error:
        return set()


def visible_sql(available: set[str] | None = None) -> str:
    """The WHERE fragment naming the rows the Products page lists.

    `available` is the table's column set; pass it and any term whose column is
    missing is dropped. Omit it and every term is written out, which is correct
    against a fully-migrated database and is what the constant below does.
    """
    def kept(columns: tuple[str, ...]) -> tuple[str, ...]:
        return columns if available is None else tuple(c for c in columns if c.lower() in available)

    on_a_store = _any_of([
        *[_id_term(c) for c in kept(_STORE_PRESENCE_IDS)],
        *[_link_term(c) for c in kept(_STORE_PRESENCE_LINKS)],
        *[_status_term(c, _STORE_LIVE_VALUES) for c in kept(_STORE_PRESENCE_STATUSES)],
    ])
    on_faire = _any_of([
        *[_id_term(c) for c in kept(_FAIRE_IDS)],
        *[_link_term(c) for c in kept(_FAIRE_LINKS)],
        *[_status_term(c, _FAIRE_LIVE_VALUES) for c in kept(_FAIRE_STATUSES)],
    ])

    # "Not on any real store, and on Faire" is the shape being excluded.
    return f"""
    TRIM(style) NOT LIKE '#%'
    AND NOT (
        NOT {on_a_store}
        AND {on_faire}
    )
"""


def visible_sql_for(conn: sqlite3.Connection) -> str:
    """`visible_sql` bound to whatever columns this database happens to have."""
    return visible_sql(dashboard_columns(conn))


# The fully-migrated form, for callers that already know their schema is current.
DASHBOARD_VISIBLE_SQL = visible_sql()
