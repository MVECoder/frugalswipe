"""Fetches issuer mails from Gmail over IMAP and hands them to the extension, which reads the offers in them.
Read-only, except label(): it adds one label and changes nothing else. Nothing is kept here."""
import email
import email.policy
import imaplib
import json
import logging
import re
from datetime import datetime
from email.utils import parseaddr, parsedate_to_datetime
from html.parser import HTMLParser
from urllib.parse import quote

from . import config

log = logging.getLogger(__name__)
MAX_PER_POLL = 300
LABEL = "FrugalSwipe-Expired"


class NotConfigured(Exception):
    pass


class _Text(HTMLParser):
    INLINE = {"a", "span", "b", "strong", "i", "em", "u", "font", "sup", "sub", "small"}
    SKIP = {"style", "script", "title"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        self.skip += tag in self.SKIP
        if tag not in self.INLINE:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        self.skip -= tag in self.SKIP and self.skip > 0
        if tag not in self.INLINE:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(re.sub(r"\s+", " ", data))


def decode(raw: bytes) -> dict:
    """A mail as plain text: {sender, name, subject, received, text}"""
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    name, address = parseaddr(str(msg.get("From", "")))
    try:
        received = parsedate_to_datetime(str(msg["Date"])).astimezone()
    except (TypeError, ValueError):
        received = datetime.now()
    body = msg.get_body(preferencelist=("html", "plain"))
    text = body.get_content() if body else ""
    if body is not None and body.get_content_subtype() == "html":
        parser = _Text()
        parser.feed(text)
        text = "".join(parser.parts)
    return {"sender": address, "name": name, "subject": str(msg.get("Subject", "")), "text": text,
            "received": received.replace(tzinfo=None).isoformat(timespec="seconds")}


def search_query(days: int) -> str:
    """Only these senders are ever fetched, whatever the caller asks."""
    rules = json.loads((config.ROOT / "extension" / "senders.json").read_text(encoding="utf-8"))
    senders = " ".join(f"from:{s['domain']}" for s in rules["senders"])
    words = " ".join(f'"{k}"' for k in rules["keywords"])
    return f"{{{senders}}} {{{words}}} newer_than:{days}d"


class Mailbox:
    """with Mailbox() as box: ..."""

    def __init__(self, connect=imaplib.IMAP4_SSL, write: bool = False):
        self.user, password = config.get_secret("gmail_user"), config.get_secret("gmail_app_password")
        if not self.user or not password:
            raise NotConfigured("Gmail is not set up")
        self.imap = connect("imap.gmail.com", 993, timeout=60)
        try:
            self.imap.login(self.user, password)
            status, _ = self.imap.select(self._all_mail(), readonly=not write)
            if status != "OK":
                raise RuntimeError("could not open the Gmail mailbox")
        except Exception:
            self.__exit__()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        try:
            self.imap.logout()
        except (OSError, imaplib.IMAP4.error):
            pass

    def _all_mail(self) -> str:
        """Folder flagged \\All, whatever the account's language calls it."""
        for line in self.imap.list()[1]:
            text = line.decode(errors="replace") if isinstance(line, bytes) else ""
            if "\\All" in text and (m := re.search(r'("(?:[^"\\]|\\.)*"|\S+)$', text)):
                return m[1]
        return "INBOX"

    def fetch(self, known: set[str], days: int) -> list[dict]:
        """Issuer mails of the last days that the extension does not know yet."""
        self.imap.literal = search_query(days).encode()
        status, data = self.imap.uid("SEARCH", "CHARSET", "UTF-8", "X-GM-RAW")
        if status != "OK":
            raise RuntimeError("Gmail search failed")
        fresh = self._ids((data[0] or b"").split(), known)[-MAX_PER_POLL:]
        return [self._one(uid, gmail_id) for uid, gmail_id in fresh]

    def _ids(self, uids, known) -> list[tuple[str, str]]:
        """Cheap pass: which of these messages are new?"""
        fresh = []
        for start in range(0, len(uids), 200):
            _, rows = self.imap.uid("FETCH", b",".join(uids[start:start + 200]).decode(), "(X-GM-MSGID)")
            for row in rows or []:
                text = row.decode(errors="replace") if isinstance(row, bytes) else ""
                msgid, uid = re.search(r"X-GM-MSGID (\d+)", text), re.search(r"\bUID (\d+)", text)
                if msgid and uid and msgid[1] not in known:
                    fresh.append((uid[1], msgid[1]))
        return fresh

    def _one(self, uid: str, gmail_id: str) -> dict:
        out = {"id": gmail_id, "link": f"https://mail.google.com/mail/?authuser={quote(self.user)}#all/{int(gmail_id):x}"}
        try:
            _, data = self.imap.uid("FETCH", uid, "(BODY.PEEK[])")  # PEEK: the mail stays unread
            return out | decode(next(part[1] for part in data if isinstance(part, tuple)))
        except (OSError, imaplib.IMAP4.abort):
            raise  # connection is gone: everything again on the next poll
        except Exception as exc:  # one odd message must not stop the others
            log.warning("a mail could not be read: %s", type(exc).__name__)
            return out | {"sender": "", "name": "", "subject": "(could not be read)", "text": "", "error": f"error: {type(exc).__name__}",
                          "received": datetime.now().isoformat(timespec="seconds")}

    def label(self, gmail_ids: list[str]) -> list[str]:
        """Add the label to these mails, for the person to review and delete. Needs write=True."""
        self.imap.create(LABEL)  # answers NO when it already exists
        for gmail_id in gmail_ids:
            _, data = self.imap.uid("SEARCH", "X-GM-MSGID", gmail_id)
            uid = (data[0] or b"").decode()
            if not uid:
                continue  # already deleted
            status, _ = self.imap.uid("STORE", uid, "+X-GM-LABELS", f"({LABEL})")
            if status != "OK":
                raise RuntimeError("Gmail refused the label")
        return gmail_ids
