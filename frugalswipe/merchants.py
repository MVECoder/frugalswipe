"""One display name per merchant. Capital One and Citi often give only a web address ("homedepot.com"),
so the best-written name any source uses for the same merchant is shown for all of them."""
import re

from .normalize import clean

_TLD = re.compile(r"\.(?:com|net|org|co|us|io|shop|store|travel|tv)(?:/.*)?$", re.I)

# Well-known names that may come only as an address. The key is worked out from the name itself.
KNOWN = """1-800-Flowers|1-800-PetMeds|5.11 Tactical|7-Eleven|AAA|AARP|Ace Hardware|Advance Auto Parts|Aéropostale|Alaska Air|Allen Edmonds|Allure Beauty Box
Ann Taylor|Ashley Furniture|ASOS|Banana Republic|Barnes & Noble|BaubleBar|Best Western|B&H Photo Video|Boost Mobile|Boscov's|Carter's|Cathay Pacific|Champs Sports
CheapOair|Chick-fil-A|Chico's|Circle K|Clarins USA|Consumer Cellular|CookUnity|Crate & Barrel|Cricket Wireless|Darn Tough|DAZN|Discount Tire|Disney Store|Disney+
Duluth Trading|Dunkin' Donuts|Eddie Bauer|Electrify America|Estée Lauder|Famous Footwear|Farm and Fleet|Finish Line|Free People|From You Flowers|FTD|GameStop|Gap Factory
Garage Clothing|Giant Food|GNC|Hanna Andersson|H&R Block|Hey Dude|Hobby Lobby|Janie and Jack|J.Crew|JD Sports|JetBlue Vacations|Kay Outlet|Kiehl's|Kirkland's|La Roche-Posay
Lane Bryant|Laura Geller|LEGO|LG|Liberty Mutual|Little Sleepies|L'Occitane|Lulus|Marc Jacobs|McDonald's|MGM Resorts|MLB Shop|MSC Cruises USA|NFL|NFL Shop|No Bull Project
Nordstrom Rack|Nothing Bundt Cakes|Office Depot|OfficeMax|PacSun|Panera Bread|Paramount+|Paula's Choice|Peacock TV|Peet's|PrettyLittleThing|Princess Polly|Priority Pass
Qatar Airways|Quantum Fiber|Raymour & Flanigan|REI|Rothy's|SeaWorld|Stop & Shop|Sur La Table|Taco Bell|Tarte Cosmetics|TeePublic|The Farmer's Dog|The North Face
The Paper Store|The RealReal|Thrive Market|Tire Rack|Tommy Bahama|Tommy John|Trader Joe's|True Religion|Turkish Airlines|Undercover Tourist|Verizon Business|Verizon Wireless
Victoria's Secret|Vitamin Shoppe|VRBO|Warby Parker|Wendy's|Whole Foods Market|Xfinity Mobile|Yankee Candle"""
ALIASES = {"ae": "American Eagle", "att": "AT&T", "businessatt": "AT&T Business", "attwireless": "AT&T Wireless", "athletagap": "Athleta", "bk": "Burger King",
           "bananarepublicgap": "Banana Republic", "bananarepublicfactorygapfactory": "Banana Republic Factory", "businesswalmart": "Walmart Business",
           "ctakitchenaid": "KitchenAid", "directplaystation": "PlayStation", "factoryjcrew": "J.Crew Factory", "fibertmobile": "T-Mobile Fiber", "fool": "The Motley Fool",
           "hm": "H&M", "homesandvillasmarriott": "Homes & Villas by Marriott", "levi": "Levi's", "membershipbjs": "BJ's Membership", "metrobytmobile": "Metro by T-Mobile",
           "officefedex": "FedEx Office", "oldnavygap": "Old Navy", "onepeloton": "Peloton", "outletmichaelkors": "Michael Kors Outlet", "plusespn": "ESPN+",
           "postpaidtmobile": "T-Mobile Postpaid", "printstaples": "Staples Print", "stamps": "Stamps.com", "booking": "Booking.com", "tjmaxxtjx": "T.J. Maxx",
           "tommy": "Tommy Hilfiger", "tradewayfair": "Wayfair Trade", "turbotaxintuit": "TurboTax", "workspacegoogle": "Google Workspace", "ustrip": "Trip.com",
           "usboden": "Boden", "uspandora": "Pandora", "kay": "Kay Jewelers", "aloyoga": "Alo Yoga", "awaytravel": "Away", "bhphotovideo": "B&H Photo Video",
           "dasherdoordash": "DoorDash Dasher", "hrblock": "H&R Block", "incauthority": "Inc Authority", "kerastaseusa": "Kérastase", "lancomeusa": "Lancôme",
           "narscosmetics": "NARS Cosmetics", "newbalance": "New Balance", "productsmailsuperhuman": "Superhuman Mail", "rackroomshoes": "Rack Room Shoes",
           "raymourflanigan": "Raymour & Flanigan", "vionicshoes": "Vionic Shoes", "hollister": "Hollister Co.", "hollisterco": "Hollister Co."}


def same_merchant(name: str) -> str:
    """Equal for 'The Home Depot', 'Homedepot' and 'homedepot.com'."""
    name = _TLD.sub("", re.sub(r"^www\.", "", clean(name).lower())).replace("&", " and ").replace("+", " plus ").replace("é", "e")
    return re.sub(r"[^a-z0-9]+", "", re.sub(r"^the\s+", "", name)) or name


_KNOWN = {same_merchant(n): n for n in re.split(r"[|\n]", KNOWN)}
_KNOWN |= {"the" + k: n for k, n in _KNOWN.items() if n.startswith("The ")} | ALIASES  # "Thenorthface"


def _quality(name: str, source: str) -> tuple:
    address = bool(_TLD.search(name)) and name == name.lower()
    return (not address, source != "capitalone", " " in name, not name.islower(), not _TLD.search(name), -len(name), name)


def display_names(rows) -> dict[str, str]:
    """(name, source) pairs -> {same_merchant key: the name to show}"""
    best = {}
    for name, source in rows:
        key = same_merchant(name)
        if key not in best or _quality(name, source) > _quality(*best[key]):
            best[key] = (name, source)
    out = {}
    for key, (name, source) in best.items():
        address = bool(_TLD.search(name)) and name == name.lower()
        if key in _KNOWN and (address or source == "capitalone"):
            name = _KNOWN[key]
        elif address:
            name = _TLD.sub("", name).removeprefix("www.")
            name = name[:1].upper() + name[1:]
        out[key] = name
    return out
