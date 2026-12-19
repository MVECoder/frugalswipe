import pytest
from fastapi.testclient import TestClient

from frugalswipe import config
from frugalswipe.api import create_app
from frugalswipe.db import SOURCES

SECRET = {"X-Offers-Secret": "s3cret"}
SAME = {"Origin": "http://127.0.0.1:8477"}
OFFER = {"merchant": "Sample Shop", "reward_text": "10% back", "expires_on": "2099-01-01"}


@pytest.fixture
def client(store):
    return TestClient(create_app(store, config.DEFAULTS, "s3cret", background=False), base_url="http://127.0.0.1:8477")


def test_secret_is_required(client):
    body = {"source": "amex", "offers": [OFFER]}
    assert client.post("/offers", json=body).status_code == 401
    assert client.post("/offers", json=body, headers={"X-Offers-Secret": "wrong"}).status_code == 401
    assert client.post("/offers", json=body, headers=SECRET).json() == {"new": 1, "updated": 0, "skipped": 0}
    assert len(client.get("/api/offers").json()) == 1


def test_one_broken_bank_does_not_affect_another(client):
    for source in ("amex", "chase"):
        client.post("/offers", json={"source": source, "offers": [OFFER]}, headers=SECRET)
    client.post("/offers", json={"source": "chase", "offers": [], "error": "Parser failed: x"}, headers=SECRET)
    client.post("/offers", json={"source": "amex", "offers": [OFFER]}, headers=SECRET)
    status = {s["source"]: s for s in client.get("/api/status").json()["sources"]}
    assert status["chase"]["stale"] and status["chase"]["count"] == 1
    assert not status["amex"]["stale"] and status["amex"]["count"] == 1


def test_unreadable_batch_is_an_error(client):
    client.post("/offers", json={"source": "citi", "offers": [{"x": 1}]}, headers=SECRET)
    assert next(s for s in client.get("/api/status").json()["sources"] if s["source"] == "citi")["stale"]


def test_other_sites_cannot_change_or_rebind(client):
    client.post("/offers", json={"source": "amex", "offers": [OFFER]}, headers=SECRET)
    body = {"status": "used"}
    assert client.post("/api/offers/1/status", json=body).status_code == 403
    assert client.post("/api/offers/1/status", json=body, headers={"Origin": "https://evil.example"}).status_code == 403
    assert client.post("/api/offers/1/status", json=body, headers=SAME).status_code == 200
    assert client.get("/api/offers", headers={"Host": "evil.example"}).status_code == 400


def test_dashboard_is_served(client):
    page = client.get("/")
    assert page.status_code == 200 and "default-src 'self'" in page.headers["content-security-policy"]
    assert client.get("/static/dashboard.js").status_code == 200


def test_every_bank_in_the_list_has_an_address(client):
    sites = client.get("/sites.js")
    assert sites.status_code == 200 and "javascript" in sites.headers["content-type"]
    for source in SOURCES:
        assert source == "email" or f"    {source}: {{" in sites.text


def test_gmail_check_needs_the_secret(client):
    assert client.post("/poll").status_code == 401 and client.get("/poll").status_code == 401
    assert client.post("/poll", headers=SECRET).json() == {"busy": True}
    assert client.get("/poll", headers=SECRET).json() == {"busy": True, "error": None, "count": 0}


def test_version_names_only_a_newer_release(client, monkeypatch):
    from frugalswipe import updates
    mine = updates.installed()
    assert client.get("/api/version").json() == {"running": mine, "files": mine, "newer": None, "page": None}
    tags = [{"tag_name": t} for t in ("v0.9.0", "v0.10.0", "nightly", None)] + [{"tag_name": "v9.0.0", "draft": True}]
    assert updates.newest(tags) == "0.10.0" and updates.newest([]) is None


def test_update_check_is_daily_and_can_be_off(store, monkeypatch):
    from frugalswipe import updates
    from frugalswipe.api import Worker
    asked = []
    monkeypatch.setattr(updates, "latest", lambda: asked.append(1) or "99.0.0")
    Worker(store, {**config.DEFAULTS, "check_for_updates": False})._updates()
    assert not asked
    worker = Worker(store, config.DEFAULTS)
    worker._updates()
    worker._updates()
    assert len(asked) == 1 and worker.latest == "99.0.0"
