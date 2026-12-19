/* One display name per merchant. Capital One and Citi often give only a web address ("homedepot.com"),
   so the best-written name any source uses for the same merchant is shown for all of them. */
globalThis.offersMerchants = (() => {
  const TLD = /\.(?:com|net|org|co|us|io|shop|store|travel|tv)(?:\/.*)?$/i;
  // Well-known names that may come only as an address. The key is worked out from the name itself.
  const KNOWN = `1-800-Flowers|1-800-PetMeds|5.11 Tactical|7-Eleven|AAA|AARP|Ace Hardware|Advance Auto Parts|Aéropostale|Alaska Air|Allen Edmonds|Allure Beauty Box
Ann Taylor|Ashley Furniture|ASOS|Banana Republic|Barnes & Noble|BaubleBar|Best Western|B&H Photo Video|Boost Mobile|Boscov's|Carter's|Cathay Pacific
Champs Sports|CheapOair|Chick-fil-A|Chico's|Circle K|Clarins USA|Consumer Cellular|CookUnity|Crate & Barrel|Cricket Wireless|Darn Tough|DAZN
Discount Tire|Disney Store|Disney+|Duluth Trading|Dunkin' Donuts|Eddie Bauer|Electrify America|Estée Lauder|Famous Footwear|Farm and Fleet|Finish Line
Free People|From You Flowers|FTD|GameStop|Gap Factory|Garage Clothing|Giant Food|GNC|Hanna Andersson|H&R Block|Hey Dude|Hobby Lobby|Janie and Jack
J.Crew|JD Sports|JetBlue Vacations|Kay Outlet|Kiehl's|Kirkland's|La Roche-Posay|Lane Bryant|Laura Geller|LEGO|LG|Liberty Mutual|Little Sleepies
L'Occitane|Lulus|Marc Jacobs|McDonald's|MGM Resorts|MLB Shop|MSC Cruises USA|NFL|NFL Shop|No Bull Project|Nordstrom Rack|Nothing Bundt Cakes
Office Depot|OfficeMax|PacSun|Panera Bread|Paramount+|Paula's Choice|Peacock TV|Peet's|PrettyLittleThing|Princess Polly|Priority Pass|Qatar Airways
Quantum Fiber|Raymour & Flanigan|REI|Rothy's|SeaWorld|Stop & Shop|Sur La Table|Taco Bell|Tarte Cosmetics|TeePublic|The Farmer's Dog|The North Face
The Paper Store|The RealReal|Thrive Market|Tire Rack|Tommy Bahama|Tommy John|Trader Joe's|True Religion|Turkish Airlines|Undercover Tourist
Verizon Business|Verizon Wireless|Victoria's Secret|Vitamin Shoppe|VRBO|Warby Parker|Wendy's|Whole Foods Market|Xfinity Mobile|Yankee Candle`;
  // Keys of addresses that say something else than the name.
  const ALIASES = {
    ae: "American Eagle", att: "AT&T", businessatt: "AT&T Business", attwireless: "AT&T Wireless", athletagap: "Athleta", bk: "Burger King",
    bananarepublicgap: "Banana Republic", bananarepublicfactorygapfactory: "Banana Republic Factory", businesswalmart: "Walmart Business",
    ctakitchenaid: "KitchenAid", directplaystation: "PlayStation", factoryjcrew: "J.Crew Factory", fibertmobile: "T-Mobile Fiber",
    fool: "The Motley Fool", hm: "H&M", homesandvillasmarriott: "Homes & Villas by Marriott", levi: "Levi's", membershipbjs: "BJ's Membership",
    metrobytmobile: "Metro by T-Mobile", officefedex: "FedEx Office", oldnavygap: "Old Navy", onepeloton: "Peloton",
    outletmichaelkors: "Michael Kors Outlet", plusespn: "ESPN+", postpaidtmobile: "T-Mobile Postpaid", printstaples: "Staples Print",
    stamps: "Stamps.com", booking: "Booking.com", tjmaxxtjx: "T.J. Maxx", tommy: "Tommy Hilfiger", tradewayfair: "Wayfair Trade",
    turbotaxintuit: "TurboTax", workspacegoogle: "Google Workspace", ustrip: "Trip.com", usboden: "Boden", uspandora: "Pandora", kay: "Kay Jewelers",
    aloyoga: "Alo Yoga", awaytravel: "Away", bhphotovideo: "B&H Photo Video", dasherdoordash: "DoorDash Dasher", hrblock: "H&R Block",
    incauthority: "Inc Authority", kerastaseusa: "Kérastase", lancomeusa: "Lancôme", narscosmetics: "NARS Cosmetics", newbalance: "New Balance",
    productsmailsuperhuman: "Superhuman Mail", rackroomshoes: "Rack Room Shoes", raymourflanigan: "Raymour & Flanigan", vionicshoes: "Vionic Shoes",
    hollister: "Hollister Co.", hollisterco: "Hollister Co.",
  };

  /** Equal for "The Home Depot", "Homedepot" and "homedepot.com". */
  function same(name) {
    const plain = offersText.clean(name).toLowerCase().replace(/^www\./, "").replace(TLD, "").replaceAll("&", " and ").replaceAll("+", " plus ").replaceAll("\u00e9", "e");
    return plain.replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "") || plain;
  }

  const known = new Map();
  for (const name of KNOWN.split(/[|\n]/)) { known.set(same(name), name); if (name.startsWith("The ")) known.set("the" + same(name), name); } // "Thenorthface"
  for (const [key, name] of Object.entries(ALIASES)) known.set(key, name);

  const isAddress = name => TLD.test(name) && name === name.toLowerCase();
  const quality = (name, source) => [!isAddress(name), source !== "capitalone", name.includes(" "), name !== name.toLowerCase(), !TLD.test(name), -name.length];
  function better(a, b) {
    const x = quality(...a), y = quality(...b), i = x.findIndex((v, n) => v !== y[n]);
    return i < 0 ? a[0] > b[0] : Number(x[i]) > Number(y[i]);
  }

  /** offers -> Map of same() to the name to show */
  function displayNames(offers) {
    const best = new Map(), out = new Map();
    for (const { merchant, source } of offers) {
      const key = same(merchant);
      if (!best.has(key) || better([merchant, source], best.get(key))) best.set(key, [merchant, source]);
    }
    for (const [key, [name, source]] of best) {
      const bare = name.replace(TLD, "").replace(/^www\./, "");
      out.set(key, known.has(key) && (isAddress(name) || source === "capitalone") ? known.get(key) : isAddress(name) ? bare[0].toUpperCase() + bare.slice(1) : name);
    }
    return out;
  }

  return { same, displayNames };
})();
