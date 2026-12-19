"""Hourly Gmail poll over IMAP. Read-only: nothing is marked read, moved or deleted.
label_expired(), run only by hand, is the one exception: it adds a label and changes nothing else."""
import imaplib
import logging
import re
from datetime import date, datetime
from urllib.parse import quote

from . import config
from .email_parser import KEYWORDS, SENDERS, parse_email

log = logging.getLogger(__name__)
MAX_PER_POLL = 300


class NotConfigured(Exception):
    pass


def search_query(days: int) -> str:
    senders = " ".join(f"from:{s['domain']}" for s in SENDERS)
    words = " ".join(f'"{k}"' for k in KEYWORDS)
    return f"{{{senders}}} {{{words}}} newer_than:{days}d"


def _all_mail(imap) -> str:
    """Folder flagged \\All, whatever the account's language calls it."""
    for line in imap.list()[1]:
        text = line.decode(errors="replace") if isinstance(line, bytes) else ""
        if "\\All" in text and (m := re.search(r'("(?:[^"\\]|\\.)*"|\S+)$', text)):
            return m[1]
    return "INBOX"


def poll(store, cfg: dict, connect=imaplib.IMAP4_SSL) -> dict:
    user, password = config.get_secret("gmail_user"), config.get_secret("gmail_app_password")
    if not user or not password:
        raise NotConfigured("Gmail is not set up: run  python -m frugalswipe set-gmail")
    counts = {"parsed": 0, "unparsed": 0, "ignored": 0, "offers": 0}
    known = store.known_emails()
    imap = connect("imap.gmail.com", 993, timeout=60)
    try:
        imap.login(user, password)
        status, _ = imap.select(_all_mail(imap), readonly=True)
        if status != "OK":
            raise RuntimeError("could not open the Gmail mailbox")
        imap.literal = search_query(cfg["gmail_lookback_days"]).encode()
        status, data = imap.uid("SEARCH", "CHARSET", "UTF-8", "X-GM-RAW")
        if status != "OK":
            raise RuntimeError("Gmail search failed")
        uids = (data[0] or b"").split()
        for uid, gmail_id in _gmail_ids(imap, uids, known)[-MAX_PER_POLL:]:
            _one(imap, uid, gmail_id, user, store, counts)
    finally:
        try:
            imap.logout()
        except (OSError, imaplib.IMAP4.error):
            pass
    return counts


def _gmail_ids(imap, uids, known) -> list[tuple[str, str]]:
    """Cheap pass: which of these messages have we not processed yet?"""
    fresh = []
    for start in range(0, len(uids), 200):
        _, rows = imap.uid("FETCH", b",".join(uids[start:start + 200]).decode(), "(X-GM-MSGID)")
        for row in rows or []:
            text = row.decode(errors="replace") if isinstance(row, bytes) else ""
            msgid, uid = re.search(r"X-GM-MSGID (\d+)", text), re.search(r"\bUID (\d+)", text)
            if msgid and uid and msgid[1] not in known:
                fresh.append((uid[1], msgid[1]))
    return fresh


def _one(imap, uid, gmail_id, user, store, counts) -> None:
    link = f"https://mail.google.com/mail/?authuser={quote(user)}#all/{int(gmail_id):x}"
    row = {"gmail_id": gmail_id, "received": datetime.now().isoformat(timespec="seconds"), "sender": "",
           "subject": "(could not be read)", "link": link, "outcome": "unparsed", "reason": None}
    try:
        _, data = imap.uid("FETCH", uid, "(BODY.PEEK[])")
        raw = next(part[1] for part in data if isinstance(part, tuple))
        result = parse_email(raw)
        row.update({k: result[k] for k in ("received", "sender", "subject", "outcome", "reason")})
        for offer in result["offers"]:
            offer["source_url"] = link
        if result["offers"]:
            saved = store.save_offers("email", result["offers"], seen_at=result["received"])
            counts["offers"] += saved["new"]
    except (OSError, imaplib.IMAP4.abort):
        raise  # connection is gone: retry the rest on the next poll
    except Exception as exc:  # one odd message must not stop the others
        log.exception("email %s could not be processed", gmail_id)
        row["outcome"], row["reason"] = "unparsed", f"error: {type(exc).__name__}"
    counts[row["outcome"]] += 1
    store.save_email(row)


EXPIRED_LABEL = "FrugalSwipe-Expired"


def is_expired(raw: bytes, today: date) -> bool:
    """Every offer in the mail has an end date, and all of them have passed."""
    ends = [o["expires_on"] for o in parse_email(raw)["offers"]]
    return bool(ends) and all(end and end < today.isoformat() for end in ends)


def label_expired(store, connect=imaplib.IMAP4_SSL, today: date | None = None, dry_run: bool = False) -> dict:
    """Label mails whose offers have all ended, for the person to review and delete."""
    user, password = config.get_secret("gmail_user"), config.get_secret("gmail_app_password")
    if not user or not password:
        raise NotConfigured("Gmail is not set up: run  python -m frugalswipe set-gmail")
    counts = {"checked": 0, "labelled": 0, "kept": 0, "subjects": []}
    imap = connect("imap.gmail.com", 993, timeout=60)
    try:
        imap.login(user, password)
        status, _ = imap.select(_all_mail(imap), readonly=dry_run)
        if status != "OK":
            raise RuntimeError("could not open the Gmail mailbox")
        if not dry_run:
            imap.create(EXPIRED_LABEL)  # answers NO when it already exists
        for mail in store.emails("parsed", limit=5000):
            _, data = imap.uid("SEARCH", "X-GM-MSGID", mail["gmail_id"])
            uid = (data[0] or b"").decode()
            if not uid:
                continue  # already deleted
            _, data = imap.uid("FETCH", uid, "(BODY.PEEK[])")
            raw = next((part[1] for part in data if isinstance(part, tuple)), None)
            counts["checked"] += 1
            if raw is None or not is_expired(raw, today or date.today()):
                counts["kept"] += 1
                continue
            if not dry_run:
                status, _ = imap.uid("STORE", uid, "+X-GM-LABELS", f"({EXPIRED_LABEL})")
                if status != "OK":
                    raise RuntimeError("Gmail refused the label")
            counts["labelled"] += 1
            counts["subjects"].append(f"{mail['received'][:10]} {mail['sender']} | {mail['subject']}")
    finally:
        try:
            imap.logout()
        except (OSError, imaplib.IMAP4.error):
            pass
    return counts
