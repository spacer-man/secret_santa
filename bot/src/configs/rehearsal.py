"""A named rehearsal always uses its own database, shared by the test bot and API."""

import os
import re

from sqlalchemy.engine import make_url

NAME = os.getenv("REHEARSAL", "").strip()
ADMINS = frozenset(
    int(value) for value in os.getenv("ADMIN_TG_IDS", "").split(",") if value.strip().isdigit()
)


def allowed(telegram_id: int | None) -> bool:
    """Moderation or debug privileges alone never grant rehearsal access."""
    return bool(NAME) and telegram_id in ADMINS


def database_url(base: str, name: str) -> str:
    if not name:
        return base
    if not re.fullmatch(r"[a-z0-9_]{1,24}", name):
        raise ValueError("REHEARSAL must contain 1–24 lowercase letters, digits or underscores")
    url = make_url(base)
    db = url.database
    if not db or db == ":memory:":
        raise ValueError("Rehearsal requires a persistent database")
    if url.get_backend_name() == "sqlite":
        if db.startswith("file:"):
            raise ValueError("Use a regular SQLite path for rehearsals")
        target = f"{db}.rehearsal_{name}"
    elif url.get_backend_name() == "postgresql":
        target = f"{db}_rehearsal_{name}"
        if len(target.encode()) > 63 or "database" in url.query:
            raise ValueError("Use a shorter, explicit PostgreSQL database name")
    else:
        raise ValueError("Unsupported rehearsal database")
    return url.set(database=target).render_as_string(hide_password=False)
