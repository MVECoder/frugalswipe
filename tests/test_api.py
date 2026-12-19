import pytest
from fastapi.testclient import TestClient

from frugalswipe import config, gmail, sheets
from frugalswipe.api import MailJob, create_app

SECRET = {"X-Offers-Secret": "s3cret"}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config, "get_secret", lambda name: None)
    return TestClient(create_app(config.DEFAULTS, "s3cret"), base_url="http://127.0.0.1:8477")


def test_every_call_needs_the_secret(client):
    for method, path in (("GET", "/ping"), ("GET", "/mail"), ("POST", "/mail"), ("POST", "/mail/label"), ("POST", "/sheet"), ("POST", "/log")):
        assert client.request(method, path, json={}).status_code == 401
        assert client.request(method, path, json={}, headers={"X-Offers-Secret": "wrong"}).status_code == 401
    assert client.get("/ping", headers=SECRET).json() == {"gmail": False, "sheet": False}
    assert client.get("/ping", headers={**SECRET, "Host": "evil.example"}).status_code == 400
    assert "Open dashboard" in client.get("/").text


def test_only_gmail_ids_are_accepted(client):
    assert client.post("/mail", json={"known": ["1 OR ALL"]}, headers=SECRET).status_code == 422
    assert client.post("/mail/label", json={"ids": ["x"]}, headers=SECRET).status_code == 422
    assert client.post("/sheet", json={"offers": []}, headers=SECRET).status_code == 409


def test_mail_job_reports_mails_or_a_reason(monkeypatch):
    job = MailJob(30)
    monkeypatch.setattr(config, "get_secret", lambda name: None)
    job.run(set())
    assert (job.busy, job.error, job.mails) == (False, "Gmail is not set up", [])

    class Broken:
        def __init__(self): raise OSError("no connection")
    monkeypatch.setattr(gmail, "Mailbox", Broken)
    job.run(set())
    assert job.error == "Gmail check failed (OSError)"


def test_sheet_rows_have_no_missing_values():
    table = sheets.rows([{"merchant": "Sample Shop", "reward_value": 5, "expires_on": None}])
    assert table[1][0] == "Sample Shop" and table[1][3] == 5 and len(table[1]) == len(sheets.COLUMNS) and None not in table[1]
