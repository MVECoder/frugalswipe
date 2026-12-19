"""Extract offers from issuer emails.

parse_email(raw bytes) -> {outcome, reason, offers, sender, subject, received}
  parsed    at least one offer found
  ignored   recognisably not a merchant offer (referral, rewards check, order confirmation...)
  unparsed  might be an offer but no merchant + reward could be read; kept with a link
"""
import email
import email.policy
import re
from datetime import date, datetime
from email.utils import parseaddr, parsedate_to_datetime
from html.parser import HTMLParser

from .normalize import DATE, clean, find_expiry, merchant_key, parse_date

# Sender rules, first match wins. layout says how "merchant / reward" line pairs are ordered in
# that sender's offer grids (None = only full sentences are trusted).
SENDERS = [
    {"domain": "capitaloneshopping.com", "card": "Capital One Shopping", "layout": "reward_first"},
    {"domain": "capitalone.com", "card": "Capital One", "layout": "merchant_first"},
    {"domain": "americanexpress.com", "card": "American Express", "layout": None},
    {"domain": "aexp.com", "card": "American Express", "layout": None},
    {"domain": "chase.com", "card": "Chase", "layout": None},
    {"domain": "citi.com", "card": "Citi", "layout": None},
    {"domain": "citibank.com", "card": "Citi", "layout": None},
    {"domain": "bankofamerica.com", "card": "Bank of America", "layout": None},
    {"domain": "bofa.com", "card": "Bank of America", "layout": None},
]
KEYWORDS = ["cash back", "% back", "statement credit", "offer", "offers"]

# Subjects that use offer words but are not merchant offers.
IGNORE_SUBJECT = re.compile(
    r"^success!|\brefer(?:ral|red|s)?\b|rewards check|is on (?:the|its) way|order confirmation|statement is|payment|"
    r"recent account activity|action recommended|points dashboard|credit limit|security alert|fraud", re.I)

_AMT = r"(?:up\s+to\s+)?(?:\$\s?\d[\d,]*(?:\.\d+)?|\d+(?:\.\d+)?\s?%)"
_KIND = r"(?:cash\s+)?(?:back|in\s+rewards|rewards|statement\s+credit|off)"
_M = (r"(?P<m>[^\n]{2,80}?)(?=\s*(?:[.!*,;:|](?:\s|$)|\n|$)"
      r"|\s+(?:now|when|with\s+your|by\s+using|until|through|before|for\s+you|and\s+(?:get|earn)|online\s+(?:by|with))\b)")
_PATTERNS = [re.compile(p, re.I) for p in (
    rf"(?P<r>spend\s+\$[\d,.]*\d(?:\s+or\s+more|\+)?[^\n.]{{0,60}}?\b(?:get|earn|receive)\s+(?:an?\s+)?{_AMT}(?:\s+{_KIND})?"
    rf"(?:,?\s+up\s+to\s+\$[\d,.]*\d)?)[^\n.]{{0,60}}?\s(?:at|from|with)\s+{_M}",
    rf"spend\s+\$[\d,.]*\d(?:\s+or\s+more|\+)?\s+(?:at|with)\s+(?P<m>[^\n,]{{2,60}}?),?\s+(?:and\s+)?(?:get|earn|receive)\s+(?:an?\s+)?{_AMT}(?:\s+{_KIND})?",
    rf"(?P<r>{_AMT}\s+off\s[^\n]{{0,90}}?\$[\d,]*\d\s+or\s+more)\s+(?:through|at|with)\s+{_M}",
    rf"(?P<r>{_AMT}\s+{_KIND}(?:,?\s+up\s+to\s+\$[\d,.]*\d)?)(?:\s+[^\n.]{{0,60}}?)?\s(?:at|from|with)\s+{_M}",
)]
_NOT_A_MERCHANT = re.compile(
    r"^(?:any|all|select|your|the\s+provided|a|an|our|this|these|participating|eligible|checkout|no|each|least|up|you|you'll|you've|you're)\b|^\W*$|\$|%", re.I)
_REWARD_LINE = re.compile(rf"^(?:earn\s+)?({_AMT}\s+(?:cash\s+)?back)$", re.I)
_SPEND_AFTER = re.compile(r"[^\n.]{0,40}?\bspend\s+\$[\d,.]*\d(?:\s+or\s+more|\+)?", re.I)
_CARD = re.compile(
    r"(?P<before>[^\n]{0,30}?)(?:ending\s+in:?|visa|mastercard|card|account)\s*(?:ending\s+in:?)?\s*[.\u2022*x]*\s*(?P<n>\d{4,5})\b", re.I)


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


def html_to_text(html: str) -> str:
    parser = _Text()
    parser.feed(html)
    return "".join(parser.parts)


def _tidy(text: str) -> str:
    lines = [line.strip() for line in clean(text).split("\n")]
    text = "\n".join(line for line in lines if line)
    text = re.sub(r"\n(?=(?:cash )?back\b)", " ", text, flags=re.I)       # "6%\nback at Dell"
    return re.sub(r"(?<=back)\n(?=at )", " ", text, flags=re.I)           # "5% back\nat Lowe's"


def sender_rule(address: str) -> dict | None:
    domain = address.rsplit("@", 1)[-1].lower()
    return next((s for s in SENDERS if domain == s["domain"] or domain.endswith("." + s["domain"])), None)


def parse_email(raw: bytes) -> dict:
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    name, address = parseaddr(str(msg.get("From", "")))
    subject = clean(str(msg.get("Subject", ""))).replace("\n", " ")
    try:
        received = parsedate_to_datetime(str(msg["Date"])).astimezone()
    except (TypeError, ValueError):
        received = datetime.now().astimezone()
    out = {"sender": address, "subject": subject, "offers": [], "reason": None,
           "received": received.replace(tzinfo=None).isoformat(timespec="seconds")}

    rule = sender_rule(address)
    if not rule:
        return {**out, "outcome": "ignored", "reason": "unknown sender"}
    if m := IGNORE_SUBJECT.search(subject):
        return {**out, "outcome": "ignored", "reason": f"not a merchant offer ({m[0].lower()})"}

    body = msg.get_body(preferencelist=("html", "plain"))
    content = body.get_content() if body else ""
    if body is not None and body.get_content_subtype() == "html":
        content = html_to_text(content)
    out["offers"] = extract_offers(subject, _tidy(content), name, rule, received.date())
    return {**out, "outcome": "parsed"} if out["offers"] else {**out, "outcome": "unparsed", "reason": "no merchant and reward found"}


def extract_offers(subject: str, text: str, sender_name: str, rule: dict, ref: date) -> list[dict]:
    full = subject + "\n" + text
    # The headline offers of a Capital One Shopping mail ("Today's Top Offers") end earlier than the rest.
    top = re.search(rf"Today's Top Offers(?P<body>.*?)Rewards offer ends on ({DATE})", text, re.I | re.S)
    expires = find_expiry(full.replace(top[0], "") if top else full, ref)
    card_name, last4 = _card(full, sender_name, rule)
    offers: dict[str, dict] = {}

    def add(merchant: str, reward: str, expiry=expires):
        merchant = merchant.strip(" \"'-")
        if len(merchant) < 2 or _NOT_A_MERCHANT.search(merchant):
            return
        # First mention wins: the headline comes before the terms.
        offers.setdefault(merchant_key(merchant), {
            "merchant": merchant, "reward_text": re.sub(r"\s+", " ", reward).strip(),
            "expires_on": expiry.isoformat() if expiry else None, "card_name": card_name, "card_last4": last4})

    if top:
        for m in _PATTERNS[-1].finditer(top["body"]):
            add(m["m"], m["r"], parse_date(top[2], ref))

    # Body first: it has the caps and minimums that a subject line leaves out.
    for source in (text, subject):
        for pattern in _PATTERNS:
            for m in pattern.finditer(source):
                reward = m["r"] if "r" in pattern.groupindex else m[0]
                tail = _SPEND_AFTER.match(source, m.end())  # "$30 back at Foo when you spend $150"
                add(m["m"], reward + (tail[0] if tail and "spend" not in reward.lower() else ""))

    if rule["layout"]:
        lines = text.split("\n")
        step = 1 if rule["layout"] == "reward_first" else -1
        for i, line in enumerate(lines):
            if (m := _REWARD_LINE.match(line)) and 0 <= i + step < len(lines) and len(lines[i + step]) <= 60:
                neighbour = lines[i + step]
                if not _REWARD_LINE.match(neighbour) and not neighbour.lower().startswith(("at ", "was ", "view ", "today's ")):
                    add(neighbour, m[1])
    return list(offers.values())


def _card(text: str, sender_name: str, rule: dict) -> tuple[str, str | None]:
    last4 = None
    for m in _CARD.finditer(text):
        line_start = text.rfind("\n", 0, m.start("n")) + 1
        if "member id" not in text[line_start:m.start("n")].lower():  # ThankYou member number, not a card
            last4 = m["n"][-4:]
            break
    name = clean(sender_name).split("|")[-1].strip()                   # "Capital One Business | Spark Cash Plus"
    specific = "|" in sender_name or re.search(r"\bcard\b", name, re.I)
    return (name if specific and name else rule["card"]), last4
