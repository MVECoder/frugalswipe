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


def test_shopping_site_rate_ends_when_no_longer_listed(store):
    old, new = "2026-12-18T09:00:00", "2026-12-19T09:00:00"
    rate = lambda m, text, **more: {"merchant": m, "reward_text": text, "card_name": "Rakuten online", **more}
    store.save_offers("rakuten", [rate("A", "2% Cash Back"), rate("B", "3% Cash Back"), rate("C", "4% Cash Back", expires_on="2099-01-01"), rate("D", "1% Cash Back")], old)
    store.save_offers("rakuten", [rate("A", "9% Cash Back"), rate("B", "3% Cash Back")], new)
    assert len(store.offers()) == 4  # A's new rate replaced its old one
    assert store.retire_unseen("rakuten", new) == 1
    assert sorted((o["merchant"], o["reward_value"]) for o in store.offers()) == [("A", 9), ("B", 3), ("C", 4)]
    store.save_offers("rakuten", [rate("A", "2% Cash Back")], new)  # the old rate came back
    assert len(store.offers()) == 4


def test_offers_without_a_card_give_way_to_named_ones(store):
    store.save_offers("chase", [offer(card_last4=None), offer(card_last4="1111")])
    assert store.drop_unnamed("chase") == 1 and [o["card_last4"] for o in store.offers()] == ["1111"]


def test_one_name_per_merchant(store):
    store.save_offers("capitalone", [offer(merchant=m) for m in ("1800contacts", "Homedepot", "Thenorthface", "Att", "Samplestore")])
    store.save_offers("rakuten", [offer(merchant=m) for m in ("1-800 Contacts", "The Home Depot")])
    store.save_offers("citi", [offer(merchant="homedepot.com"), offer(merchant="sampleshop.com")])
    names = [(o["merchant_as_given"], o["merchant"]) for o in store.offers()]
    assert dict(names) == {"1800contacts": "1-800 Contacts", "1-800 Contacts": "1-800 Contacts", "Homedepot": "The Home Depot", "The Home Depot": "The Home Depot",
                           "homedepot.com": "The Home Depot", "Thenorthface": "The North Face", "Att": "AT&T", "Samplestore": "Samplestore", "sampleshop.com": "Sampleshop"}
