"""SQLite storage: dedup on (source, card, merchant, reward, expiry), expiry and purge."""
import sqlite3
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from pathlib import Path

from .merchants import display_names, same_merchant
from .normalize import clean, merchant_key, num, parse_date, parse_reward

SOURCES = ("amex", "chase", "citi", "bofa", "capitalone", "capitaloneshopping", "paypal", "rakuten", "email")
STORES = ("capitaloneshopping", "paypal", "rakuten")  # their rates change daily and mostly have no end date
STATUSES = ("available", "added", "used", "expired")

SCHEMA = """
CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL, card_name TEXT, card_last4 TEXT, merchant TEXT NOT NULL,
  reward_type TEXT, reward_value REAL, min_spend REAL, max_reward REAL,
  expires_on TEXT, status TEXT NOT NULL DEFAULT 'available',
  first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, source_url TEXT,
  reward_text TEXT,            -- the issuer's own wording ("Up to 28% back")
  base_key TEXT NOT NULL,      -- source|card|merchant|reward
  expired_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS offers_dedup ON offers(base_key, COALESCE(expires_on, ''));
CREATE TABLE IF NOT EXISTS sources (
  source TEXT PRIMARY KEY, last_ok TEXT, last_attempt TEXT, last_error TEXT
);
CREATE TABLE IF NOT EXISTS emails (
  gmail_id TEXT PRIMARY KEY, received TEXT, sender TEXT, subject TEXT,
  link TEXT, outcome TEXT NOT NULL, reason TEXT   -- outcome: parsed | unparsed | ignored | dismissed
);
"""


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")


class Store:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as con:
            con.execute("PRAGMA journal_mode=WAL")
            con.executescript(SCHEMA)

    @contextmanager
    def connect(self):
        con = sqlite3.connect(self.path, timeout=15)
        con.row_factory = sqlite3.Row
        try:
            with con:
                yield con
        finally:
            con.close()

    # --- writing -----------------------------------------------------------
    def save_offers(self, source: str, offers: list[dict], seen_at: str | None = None) -> dict:
        """Insert or refresh offers. A bad offer is skipped and counted, never fatal."""
        result = {"new": 0, "updated": 0, "skipped": 0}
        with self.connect() as con:
            for raw in offers:
                try:
                    offer = normalize_offer(source, raw, seen_at or now())
                except (ValueError, TypeError, AttributeError):
                    result["skipped"] += 1
                    continue
                result["new" if self._upsert(con, offer) else "updated"] += 1
                if source != "email" and not offer["expires_on"]:
                    self._supersede(con, offer)
        return result

    def _supersede(self, con, o: dict) -> None:
        """Without an end date, a site's newest rate for a merchant on a card replaces its earlier one."""
        prefix = o["base_key"].rsplit("|", 1)[0] + "|"
        con.execute("UPDATE offers SET status='expired', expired_at=? WHERE substr(base_key, 1, ?)=? AND base_key<>? "
                    "AND expires_on IS NULL AND status='available' AND last_seen < ?",
                    (o["last_seen"][:10], len(prefix), prefix, o["base_key"], o["last_seen"]))

    def _upsert(self, con, o: dict) -> bool:
        match = _find_match(con.execute("SELECT * FROM offers WHERE base_key=?", (o["base_key"],)).fetchall(), o)
        if match is None:
            cols = ", ".join(o)
            con.execute(f"INSERT INTO offers ({cols}) VALUES ({', '.join(':' + c for c in o)})", o)
            return True
        status = o["status"]
        if match["status"] == "used" or (match["status"] == "added" and o["source"] == "email"):
            status = match["status"]  # an email can't know; "used" is the person's own mark
        con.execute(
            """UPDATE offers SET status=?, expired_at=NULL, last_seen=MAX(last_seen, ?), first_seen=MIN(first_seen, ?),
                 expires_on=COALESCE(expires_on, ?), card_name=COALESCE(?, card_name),
                 max_reward=COALESCE(?, max_reward), reward_text=COALESCE(?, reward_text),
                 source_url=COALESCE(?, source_url) WHERE id=?""",
            (status, o["last_seen"], o["first_seen"], o["expires_on"], o["card_name"],
             o["max_reward"], o["reward_text"], o["source_url"], match["id"]))
        return False

    def retire_unseen(self, source: str, seen_at: str) -> int:
        """After a complete scan of a shopping site: undated rates it no longer lists are over."""
        with self.connect() as con:
            return con.execute("UPDATE offers SET status='expired', expired_at=? WHERE source=? AND status='available' "
                               "AND expires_on IS NULL AND last_seen < ?", (seen_at[:10], source, seen_at)).rowcount

    def drop_unnamed(self, source: str) -> int:
        """Every offer now names its card: earlier copies without a card are duplicates."""
        with self.connect() as con:
            return con.execute("DELETE FROM offers WHERE source=? AND card_last4 IS NULL AND status<>'used'", (source,)).rowcount

    def mark_source(self, source: str, error: str | None = None) -> None:
        with self.connect() as con:
            con.execute("INSERT OR IGNORE INTO sources(source) VALUES (?)", (source,))
            if error:  # keep last_ok and every stored offer: that is the "stale since" badge
                con.execute("UPDATE sources SET last_attempt=?, last_error=? WHERE source=?", (now(), error[:300], source))
            else:
                con.execute("UPDATE sources SET last_attempt=?, last_ok=?, last_error=NULL WHERE source=?", (now(), now(), source))

    def set_status(self, offer_id: int, status: str) -> bool:
        with self.connect() as con:
            return con.execute("UPDATE offers SET status=? WHERE id=?", (status, offer_id)).rowcount == 1

    def save_email(self, row: dict) -> None:
        with self.connect() as con:
            con.execute("INSERT OR REPLACE INTO emails(gmail_id, received, sender, subject, link, outcome, reason) "
                        "VALUES (:gmail_id, :received, :sender, :subject, :link, :outcome, :reason)", row)

    def dismiss_email(self, gmail_id: str) -> bool:
        with self.connect() as con:
            return con.execute("UPDATE emails SET outcome='dismissed' WHERE gmail_id=?", (gmail_id,)).rowcount == 1

    def housekeeping(self, no_expiry_days: int = 30, purge_after_days: int = 30, today: date | None = None) -> None:
        """Expire by date (or, with no date, when long unseen); purge after the grace period."""
        today = today or date.today()
        with self.connect() as con:
            con.execute(
                "UPDATE offers SET status='expired', expired_at=COALESCE(expires_on, ?) WHERE status IN ('available','added') "
                "AND (expires_on < ? OR (expires_on IS NULL AND substr(last_seen,1,10) < ?))",
                (today.isoformat(), today.isoformat(), (today - timedelta(days=no_expiry_days)).isoformat()))
            cutoff = (today - timedelta(days=purge_after_days)).isoformat()
            con.execute("DELETE FROM offers WHERE (status='expired' AND expired_at < ?) OR (status='used' AND "
                        "COALESCE(expires_on, substr(last_seen,1,10)) < ?)", (cutoff, cutoff))

    # --- reading -----------------------------------------------------------
    def offers(self, include_expired: bool = False) -> list[dict]:
        where = "" if include_expired else "WHERE status <> 'expired'"
        with self.connect() as con:
            rows = con.execute(f"SELECT * FROM offers {where} ORDER BY expires_on IS NULL, expires_on, merchant COLLATE NOCASE").fetchall()
            names = display_names(con.execute("SELECT DISTINCT merchant, source FROM offers").fetchall())
        return [{k: r[k] for k in r.keys() if k not in ("base_key", "expired_at")}
                | {"merchant": names[same_merchant(r["merchant"])], "merchant_as_given": r["merchant"]} for r in rows]

    def source_status(self, stale_after_hours: int = 48) -> list[dict]:
        limit = (datetime.now() - timedelta(hours=stale_after_hours)).isoformat(timespec="seconds")
        with self.connect() as con:
            rows = {r["source"]: dict(r) for r in con.execute("SELECT * FROM sources")}
            counts = dict(con.execute("SELECT source, COUNT(*) FROM offers WHERE status <> 'expired' GROUP BY source").fetchall())
        out = []
        for source in SOURCES:
            row = rows.get(source, {"source": source, "last_ok": None, "last_attempt": None, "last_error": None})
            row["count"] = counts.get(source, 0)
            row["stale"] = bool(row["last_attempt"]) and (bool(row["last_error"]) or (row["last_ok"] or "") < limit)
            out.append(row)
        return out

    def emails(self, outcome: str, limit: int = 200) -> list[dict]:
        with self.connect() as con:
            return [dict(r) for r in con.execute("SELECT * FROM emails WHERE outcome=? ORDER BY received DESC LIMIT ?", (outcome, limit))]

    def known_emails(self) -> set[str]:
        with self.connect() as con:
            return {r[0] for r in con.execute("SELECT gmail_id FROM emails")}


def normalize_offer(source: str, raw: dict, seen_at: str) -> dict:
    """Fill gaps from the issuer's wording and build the dedup key."""
    if source not in SOURCES:
        raise ValueError(f"unknown source {source!r}")
    merchant = clean(str(raw.get("merchant") or "")).replace("\n", " ")
    if not merchant:
        raise ValueError("offer has no merchant")
    text = clean(raw.get("reward_text")).replace("\n", " ") or None
    parsed = parse_reward(text or "")
    reward_type, reward_value = raw.get("reward_type"), num(raw.get("reward_value"))
    if reward_type not in ("percent", "fixed", "points") or reward_value is None:
        reward_type, reward_value = parsed["reward_type"], parsed["reward_value"]
    if not text and reward_value is None:
        raise ValueError("offer has no reward")
    min_spend = num(raw.get("min_spend")) or parsed["min_spend"]
    max_reward = num(raw.get("max_reward")) or parsed["max_reward"]
    last4 = "".join(c for c in str(raw.get("card_last4") or "") if c.isdigit())[-4:] or None
    card_name = clean(raw.get("card_name")) or None
    expires = parse_date(raw.get("expires_on"), date.fromisoformat(seen_at[:10]))
    url = str(raw.get("source_url") or "")
    reward_key = f"{reward_type}:{reward_value:g}:{min_spend or 0:g}" if reward_value is not None else f"text:{text.lower()}"
    return {
        "source": source, "card_name": card_name, "card_last4": last4, "merchant": merchant[:200],
        "reward_type": reward_type, "reward_value": reward_value, "min_spend": min_spend, "max_reward": max_reward,
        "expires_on": expires.isoformat() if expires else None,
        "status": raw.get("status") if raw.get("status") in ("available", "added") else "available",
        "first_seen": seen_at, "last_seen": seen_at,
        "source_url": url if url.startswith(("https://", "http://")) else None, "reward_text": text and text[:300],
        "base_key": "|".join((source, last4 or (card_name or "").lower(), merchant_key(merchant), reward_key)),
    }


def _find_match(rows, o: dict):
    """Same offer = same key and same expiry. 'N days left' wording can shift a computed date by
    a day and some pages omit the date, so a one-day difference or a missing date also matches."""
    live = [r for r in rows if r["status"] != "expired"]
    new = o["expires_on"]
    for r in rows:
        if r["expires_on"] == new:
            return r
    for r in live:
        if new and r["expires_on"] and abs((date.fromisoformat(new) - date.fromisoformat(r["expires_on"])).days) <= 1:
            return r
    for r in live:
        if not new or not r["expires_on"]:
            return r
    return None
