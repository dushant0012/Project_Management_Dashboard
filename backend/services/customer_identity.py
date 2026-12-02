"""The same name/email normalization used by the W-List directory grouping."""
def name_key(value) -> str:
    return " ".join(str(value or "").split()).lower()


def email_key(value) -> str:
    return str(value or "").strip().lower()


def register_sqlite_functions(conn) -> None:
    # Read-only view expressions, deliberately not indexes/triggers: external
    # import tools can still write the database without registering functions.
    conn.create_function("customer_identity_name", 1, name_key, deterministic=True)
    conn.create_function("customer_identity_email", 1, email_key, deterministic=True)
