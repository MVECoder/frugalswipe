"""Turn raw offer text into numbers and dates. Used for bank offers and emails alike."""
import re
import unicodedata
from datetime import date, datetime, timedelta

_INVISIBLE = re.compile("[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
_QUOTES = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"'})


def clean(text: str | None) -> str:
    """NFKC (Capital One writes '4\u20245%'), drop invisible padding, straighten quotes, tidy spaces."""
    text = _INVISIBLE.sub("", unicodedata.normalize("NFKC", text or "")).translate(_QUOTES)
    return re.sub(r"[^\S\n]+", " ", text).strip()


# --- rewards ---------------------------------------------------------------
_USD = r"\$\s?(\d[\d,]*(?:\.\d+)?)"
_MIN = [re.compile(p, re.I) for p in (
    rf"spend(?:ing)?\s+(?:a\s+(?:total|minimum)\s+of\s+)?(?:at\s+least\s+)?{_USD}(?:\s*\+|\s+or\s+more)?",
    rf"min(?:imum|\.)?\s*(?:purchase|spend|order)?\s*(?:of\s+)?{_USD}",
    rf"(?:(?:purchases?|orders?|booking)\s+)?(?:of|on|over)\s+{_USD}(?:\s*\+|\s+or\s+more)",
    rf"{_USD}(?:\s*\+|\s+or\s+more)",
)]
_CAP = re.compile(rf"(?:up\s+to|max(?:imum|\.)?(?:\s+of)?|limit(?:\s+of)?)\s+(?:a\s+(?:total|max\w*)\s+of\s+)?{_USD}", re.I)
_PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s*%")
_POINTS = re.compile(
    r"\+?(\d+(?:\.\d+)?)\s*x(?![\w])|"
    r"\+?(\d[\d,]*)\s+(?:(?:bonus|extra|additional|membership|rewards|thankyou)\W*\s*)*(?:points?|miles)\b", re.I)


def num(value) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(str(value).replace(",", "").replace("$", "").strip())
    except ValueError:
        return None


def parse_reward(text: str) -> dict:
    """-> {reward_type, reward_value, min_spend, max_reward}; unknown parts are None."""
    rest = clean(text)
    out = {"reward_type": None, "reward_value": None, "min_spend": None, "max_reward": None}
    for pattern in _MIN:
        if m := pattern.search(rest):
            out["min_spend"] = num(m[1])
            rest = rest[:m.start()] + " " + rest[m.end():]
            break
    # "up to $20" is a cap only when some other reward is left once it is removed;
    # in "Up to $45 back" it is the reward itself.
    if cap := _CAP.search(rest):
        without = rest[:cap.start()] + " " + rest[cap.end():]
        if _PERCENT.search(without) or _POINTS.search(without) or re.search(_USD, without):
            out["max_reward"] = num(cap[1])
            rest = without
    found = [(m.start(), kind, next(g for g in m.groups() if g)) for kind, m in (
        ("percent", _PERCENT.search(rest)), ("fixed", re.search(_USD, rest)), ("points", _POINTS.search(rest))) if m]
    if found:
        _, out["reward_type"], value = min(found)
        out["reward_value"] = num(value)
    return out


# --- dates -----------------------------------------------------------------
_MONTHS = {m: i for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split(), 1)}
_MON = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?"
DATE = (rf"(?:\d{{4}}-\d{{2}}-\d{{2}}|\d{{1,2}}/\d{{1,2}}(?:/\d{{2,4}})?"
        rf"|{_MON}\s+\d{{1,2}}(?:st|nd|rd|th)?(?:,?\s+\d{{4}})?|\d{{1,2}}\s+{_MON}\s+\d{{4}})")


def _build(year: int | None, month: int, day: int, ref: date) -> date | None:
    try:
        if year:
            return date(year + 2000 if year < 100 else year, month, day)
        guess = date(ref.year, month, day)  # no year given: nearest sensible one
        return guess if guess >= ref - timedelta(days=60) else date(ref.year + 1, month, day)
    except ValueError:
        return None


def parse_date(value, ref: date | None = None) -> date | None:
    """Accepts ISO dates/timestamps, epoch ms, US dates, 'Dec 20', '7 days left', 'tomorrow'."""
    ref = ref or date.today()
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)) or re.fullmatch(r"\d{12,13}", str(value)):
        try:
            return datetime.fromtimestamp(float(value) / 1000).date()
        except (OSError, OverflowError, ValueError):
            return None
    text = clean(str(value)).lower()
    if re.match(r"\d{4}-\d{2}-\d{2}t", text):
        try:
            stamp = datetime.fromisoformat(text.upper())
            # Midnight means "a date"; any other time with a zone is converted to local.
            return stamp.date() if not (stamp.hour or stamp.minute) or not stamp.tzinfo else stamp.astimezone().date()
        except ValueError:
            pass
    if m := re.search(r"(\d{4})-(\d{2})-(\d{2})", text):
        return _build(int(m[1]), int(m[2]), int(m[3]), ref)
    if m := re.search(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?", text):
        return _build(int(m[3]) if m[3] else None, int(m[1]), int(m[2]), ref)
    if m := re.search(rf"({_MON})\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:,?\s+(\d{{4}}))?", text):
        return _build(int(m[3]) if m[3] else None, _MONTHS[m[1][:3]], int(m[2]), ref)
    if m := re.search(rf"(\d{{1,2}})\s+({_MON})\s+(\d{{4}})", text):
        return _build(int(m[3]), _MONTHS[m[2][:3]], int(m[1]), ref)
    if m := re.search(r"(\d+)\s+days?\b", text):
        return ref + timedelta(days=int(m[1]))
    if "tomorrow" in text:
        return ref + timedelta(days=1)
    if "today" in text:
        return ref
    return None


_EXPIRY = [re.compile(rf"\b(?:{words})\b[^\n]{{0,25}}?\b({DATE})", re.I) for words in (
    r"expir\w*|ends?|valid\s+(?:through|thru|until)", r"until|through|thru|by|before")]


def find_expiry(text: str, ref: date) -> date | None:
    """First 'expires/ends/until <date>' in free text; explicit expiry words win."""
    for pattern in _EXPIRY:
        if m := pattern.search(text):
            return parse_date(m[1], ref)
    return None


def merchant_key(name: str) -> str:
    name = re.sub(r"^www\.|\.(?:com|net|org|co|us)$", "", clean(name).lower())
    return re.sub(r"[^a-z0-9]+", "", name) or name
