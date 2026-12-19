import imaplib
from datetime import date
from pathlib import Path

import pytest

from frugalswipe import config, gmail_poller
from frugalswipe.email_parser import parse_email

EML = Path(__file__).parent / "eml"


def parse(name):
    result = parse_email((EML / f"{name}.eml").read_bytes())
    return result, {o["merchant"]: (o["reward_text"], o["expires_on"]) for o in result["offers"]}


def test_capitalone_shopping():
    result, offers = parse("capitalone_shopping")
    assert result["outcome"] == "parsed"
    assert offers == {"Sample Hardware": ("Up to 9% back", "2026-12-17"), "Sample Garden": ("Up to 13% back", "2026-12-20"),
                      "Sample Wireless": ("Up to $45 back", "2026-12-20")}


def test_capitalone_merchant_offers():
    result, offers = parse("capitalone_merchant_offers")
    assert set(offers) == {"Sample Laptops", "Sample Pizza", "Sample Shoes"}
    assert {(o["card_name"], o["card_last4"]) for o in result["offers"]} == {("Sample Card", "0000")}


@pytest.mark.parametrize("name, merchant, expires, value, low, cap", [
    ("amex_invented", "Sample Grill", "2027-01-31", 20, 100, None),
    ("chase_invented", "Sample Market", "2027-01-15", 30, 150, None),
    ("bofa_invented", "Sample Coffee", "2026-12-31", 10, None, 5),
])
def test_sentences(store, name, merchant, expires, value, low, cap):
    result, _ = parse(name)
    store.save_offers("email", result["offers"], seen_at=result["received"])
    (o,) = store.offers(True)
    assert (o["merchant"], o["expires_on"], o["reward_value"], o["min_spend"], o["max_reward"]) == (merchant, expires, value, low, cap)


def test_unreadable_and_ignored():
    assert parse("citi_unreadable")[0]["outcome"] == "unparsed"
    assert parse("referral_ignored")[0]["outcome"] == "ignored"


class FakeImap:
    """Serves the sample files the way Gmail answers; message 99 is broken."""
    files = sorted(EML.glob("*.eml"))
    fetched, stored = [], []
    may_write = False

    def __init__(self, *args, **kwargs): pass
    def login(self, user, password): assert password == "app-password"
    def logout(self): pass
    def list(self): return "OK", [b'(\\HasNoChildren) "/" "INBOX"', b'(\\All \\HasNoChildren) "/" "[Gmail]/All Mail"']

    def select(self, box, readonly):
        assert box == '"[Gmail]/All Mail"' and readonly is not self.may_write
        return "OK", []

    def uid(self, command, *args):
        ids = list(range(1, len(self.files) + 1)) + [99]
        if command == "SEARCH" and args[0] == "X-GM-MSGID":
            return "OK", [str(int(args[1]) - 1000).encode()]
        if command == "STORE":
            assert args[1:] == ("+X-GM-LABELS", "(FrugalSwipe-Expired)")  # adds one label, nothing else
            self.stored.append(args[0])
            return "OK", []
        if command == "SEARCH":
            assert b"from:chase.com" in self.literal
            return "OK", [" ".join(map(str, ids)).encode()]
        if args[1] == "(X-GM-MSGID)":
            return "OK", [f"{i} (X-GM-MSGID {1000 + i} UID {i})".encode() for i in ids]
        assert args[1] == "(BODY.PEEK[])"       # never marks mail as read
        self.fetched.append(args[0])
        if args[0] == "99":
            return "OK", [None]
        return "OK", [(b"1 (BODY[] {1}", self.files[int(args[0]) - 1].read_bytes()), b")"]


def test_poll(store, monkeypatch):
    monkeypatch.setattr(config, "get_secret", {"gmail_user": "someone@example.com", "gmail_app_password": "app-password"}.get)
    cfg, FakeImap.fetched = {"gmail_lookback_days": 30}, []
    counts = gmail_poller.poll(store, cfg, connect=FakeImap)
    assert counts == {"parsed": 5, "unparsed": 2, "ignored": 1, "offers": 9}
    assert len(store.emails("unparsed")) == 2 and store.emails("unparsed")[0]["link"].startswith("https://mail.google.com/")
    FakeImap.fetched.clear()
    assert gmail_poller.poll(store, cfg, connect=FakeImap)["offers"] == 0 and FakeImap.fetched == []


def test_label_expired(store, monkeypatch):
    class Writable(FakeImap):
        may_write = True
        def create(self, name): return "NO", [b"exists"]
    monkeypatch.setattr(config, "get_secret", {"gmail_user": "someone@example.com", "gmail_app_password": "app-password"}.get)
    gmail_poller.poll(store, {"gmail_lookback_days": 30}, connect=FakeImap)
    names, FakeImap.stored[:] = [f.stem for f in FakeImap.files], []
    day = date(2026, 12, 19)      # one offer in the Shopping mail is still good until Dec 20
    assert gmail_poller.label_expired(store, connect=Writable, today=day)["labelled"] == 0
    assert gmail_poller.label_expired(store, connect=FakeImap, today=date(2027, 1, 1), dry_run=True)["labelled"] == 2
    assert FakeImap.stored == []
    gmail_poller.label_expired(store, connect=Writable, today=date(2027, 1, 1))
    assert sorted(names[int(uid) - 1] for uid in FakeImap.stored) == ["bofa_invented", "capitalone_shopping"]  # undated mail is kept


def test_lost_connection_is_retried_next_time(store, monkeypatch):
    class Dropped(FakeImap):
        def uid(self, command, *args):
            if args[-1] == "(BODY.PEEK[])":
                raise imaplib.IMAP4.abort("gone")
            return super().uid(command, *args)
    monkeypatch.setattr(config, "get_secret", {"gmail_user": "someone@example.com", "gmail_app_password": "app-password"}.get)
    with pytest.raises(imaplib.IMAP4.abort):
        gmail_poller.poll(store, {"gmail_lookback_days": 30}, connect=Dropped)
    assert store.known_emails() == set()


def test_not_configured(store, monkeypatch):
    monkeypatch.setattr(config, "get_secret", lambda name: None)
    with pytest.raises(gmail_poller.NotConfigured):
        gmail_poller.poll(store, {})
