import imaplib
import json
from pathlib import Path

import pytest

from frugalswipe import config, gmail

EML = Path(__file__).parent / "eml"


@pytest.fixture(autouse=True)
def account(monkeypatch):
    monkeypatch.setattr(config, "get_secret", {"gmail_user": "someone@example.com", "gmail_app_password": "app-password"}.get)


def test_decoded_mails_are_what_the_extension_is_tested_with():
    """tests/mails.json is the input of tests/mail.test.js. After changing a sample: python tests/test_gmail.py"""
    assert decoded() == json.loads((Path(__file__).parent / "mails.json").read_text(encoding="utf-8"))


def decoded() -> dict:
    mails = {f.stem: gmail.decode(f.read_bytes()) for f in sorted(EML.glob("*.eml"))}
    return {name: {**mail, "received": mail["received"][:10] + "T12:00:00"} for name, mail in mails.items()}  # any time zone


class FakeImap:
    """Serves the sample files the way Gmail answers; message 99 is broken."""
    files = sorted(EML.glob("*.eml"))

    def __init__(self, *args, **kwargs): self.fetched, self.stored, self.readonly = [], [], None
    def login(self, user, password): assert password == "app-password"
    def logout(self): pass
    def create(self, name): return "NO", [b"exists"]
    def list(self): return "OK", [b'(\\HasNoChildren) "/" "INBOX"', b'(\\All \\HasNoChildren) "/" "[Gmail]/All Mail"']

    def select(self, box, readonly):
        assert box == '"[Gmail]/All Mail"'
        self.readonly = readonly
        return "OK", []

    def uid(self, command, *args):
        ids = list(range(1, len(self.files) + 1)) + [99]
        if command == "SEARCH" and args[0] == "X-GM-MSGID":
            return "OK", [str(int(args[1]) - 1000).encode() if args[1] != "5000" else b""]
        if command == "STORE":
            assert not self.readonly and args[1:] == ("+X-GM-LABELS", "(FrugalSwipe-Expired)")  # adds one label, nothing else
            self.stored.append(args[0])
            return "OK", []
        if command == "SEARCH":
            assert b"from:chase.com" in self.literal and b"newer_than:30d" in self.literal
            return "OK", [" ".join(map(str, ids)).encode()]
        if args[1] == "(X-GM-MSGID)":
            return "OK", [f"{i} (X-GM-MSGID {1000 + i} UID {i})".encode() for i in ids]
        assert args[1] == "(BODY.PEEK[])"       # never marks mail as read
        self.fetched.append(args[0])
        if args[0] == "99":
            return "OK", [None]
        return "OK", [(b"1 (BODY[] {1}", self.files[int(args[0]) - 1].read_bytes()), b")"]


def test_fetches_only_new_mails_and_survives_a_broken_one():
    with gmail.Mailbox(connect=FakeImap) as box:
        mails = box.fetch(set(), 30)
        assert box.imap.readonly and len(mails) == len(FakeImap.files) + 1
        assert mails[0]["link"].startswith("https://mail.google.com/") and "error" not in mails[0] and mails[-1]["error"] == "error: StopIteration"
        box.imap.fetched.clear()
        assert box.fetch({m["id"] for m in mails}, 30) == [] and box.imap.fetched == []


def test_label():
    with gmail.Mailbox(connect=FakeImap, write=True) as box:
        assert box.label(["1002", "5000"]) == ["1002", "5000"]  # 5000 was deleted: nothing to do
        assert box.imap.stored == ["2"]


def test_lost_connection_is_an_error():
    class Dropped(FakeImap):
        def uid(self, command, *args):
            if args[-1] == "(BODY.PEEK[])":
                raise imaplib.IMAP4.abort("gone")
            return super().uid(command, *args)
    with gmail.Mailbox(connect=Dropped) as box, pytest.raises(imaplib.IMAP4.abort):
        box.fetch(set(), 30)


if __name__ == "__main__":
    (Path(__file__).parent / "mails.json").write_text(json.dumps(decoded(), indent=1, ensure_ascii=True) + "\n", encoding="utf-8", newline="\n")
