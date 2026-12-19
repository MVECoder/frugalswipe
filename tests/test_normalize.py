from datetime import date

import pytest

from frugalswipe.normalize import merchant_key, parse_date, parse_reward

REF = date(2026, 12, 19)


@pytest.mark.parametrize("text, kind, value, low, cap", [
    ("10% cash back, up to $5", "percent", 10, None, 5),
    ("Up to $45 back", "fixed", 45, None, None),
    ("Spend $100 or more, earn $20 back", "fixed", 20, 100, None),
    ("Spend $1,000 or more, earn $200 back, up to 3 times", "fixed", 200, 1000, None),
    ("Earn 5X points per dollar", "points", 5, None, None),
    ("Spend $50, earn 2,000 Membership Rewards\u00ae points", "points", 2000, 50, None),
    ("Earn 4\u20245% back", "percent", 4.5, None, None),
    ("$8 cash back on $40 or more", "fixed", 8, 40, None),
    ("Something nice", None, None, None, None),
])
def test_reward(text, kind, value, low, cap):
    assert parse_reward(text) == {"reward_type": kind, "reward_value": value, "min_spend": low, "max_reward": cap}


@pytest.mark.parametrize("text, expected", [
    ("2027-01-31", date(2027, 1, 31)), ("Expires 1/31/27", date(2027, 1, 31)), ("Jan 5", date(2027, 1, 5)),
    ("Dec 20", date(2026, 12, 20)), ("7 days left", date(2026, 12, 26)), ("Expires tomorrow", date(2026, 12, 20)),
    ("2027-01-31T00:00:00Z", date(2027, 1, 31)), ("no date", None), ("13/45/2026", None), (None, None),
])
def test_date(text, expected):
    assert parse_date(text, REF) == expected


def test_merchant_key():
    assert merchant_key("Lowe\u2019s") == merchant_key("LOWES.com") == "lowes"


def test_hostile_wording_is_not_slow():
    import time
    start = time.monotonic()
    parse_reward("9 bonus" + " bonus" * 2000 + " x")
    assert time.monotonic() - start < 1
