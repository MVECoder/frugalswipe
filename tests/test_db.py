from datetime import date, timedelta

TODAY = date.today()


def offer(**changes):
    return {"merchant": "Sample Shop", "reward_text": "10% back", "card_name": "Card", "card_last4": "0000",
            "expires_on": (TODAY + timedelta(days=10)).isoformat(), **changes}


def test_dedup_and_status_refresh(store):
    assert store.save_offers("amex", [offer(), offer()]) == {"new": 1, "updated": 1, "skipped": 0}
    store.save_offers("amex", [offer(status="added")])
    assert [o["status"] for o in store.offers()] == ["added"]


def test_different_card_reward_or_expiry_is_a_different_offer(store):
    later = (TODAY + timedelta(days=40)).isoformat()
    store.save_offers("amex", [offer(), offer(card_last4="1111"), offer(reward_text="12% back"), offer(expires_on=later)])
    assert len(store.offers()) == 4


def test_days_left_rounding_and_missing_date_do_not_duplicate(store):
    store.save_offers("capitalone", [offer(), offer(expires_on=(TODAY + timedelta(days=11)).isoformat()), offer(expires_on=None)])
    assert len(store.offers()) == 1


def test_used_survives_a_rescan(store):
    store.save_offers("chase", [offer()])
    store.set_status(store.offers()[0]["id"], "used")
    store.save_offers("chase", [offer(status="added")])
    assert store.offers()[0]["status"] == "used"


def test_bad_offers_are_skipped_not_fatal(store):
    result = store.save_offers("citi", [{}, None, offer(), {"merchant": "No reward"}])
    assert result == {"new": 1, "updated": 0, "skipped": 3}


def test_expire_then_purge(store):
    store.save_offers("amex", [offer()])
    end = TODAY + timedelta(days=10)
    store.housekeeping(today=end)
    assert store.offers()[0]["status"] == "available"       # still valid on its last day
    store.housekeeping(today=end + timedelta(days=1))
    assert store.offers() == [] and store.offers(True)[0]["status"] == "expired"
    store.housekeeping(today=end + timedelta(days=30))
    assert len(store.offers(True)) == 1
    store.housekeeping(today=end + timedelta(days=31))
    assert store.offers(True) == []


def test_failed_source_keeps_offers_and_goes_stale(store):
    store.save_offers("chase", [offer()])
    store.mark_source("chase")
    store.mark_source("chase", "Signed out")
    chase = next(s for s in store.source_status() if s["source"] == "chase")
    assert chase["stale"] and chase["last_ok"] and chase["last_error"] == "Signed out" and chase["count"] == 1


def test_sorted_by_expiry_blank_last(store):
    store.save_offers("amex", [offer(merchant="C", expires_on=None), offer(merchant="B"),
                               offer(merchant="A", expires_on=(TODAY + timedelta(days=2)).isoformat())])
    assert [o["merchant"] for o in store.offers()] == ["A", "B", "C"]
