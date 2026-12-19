/* Turns offer wording into numbers and dates, for bank offers and emails alike. Nothing else interprets wording.
   Dates are "YYYY-MM-DD" and times "YYYY-MM-DDTHH:MM:SS", both local, so they compare as text. */
globalThis.offersText = (() => {
  const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

  /** NFKC (Capital One writes '4\u20245%'), drop invisible padding, straighten quotes, tidy spaces. */
  const clean = text => String(text ?? "").normalize("NFKC").replace(INVISIBLE, "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\S\n]+/g, " ").trim();

  // --- rewards -------------------------------------------------------------
  const USD = String.raw`\$\s?(\d[\d,]*(?:\.\d+)?)`, MORE = String.raw`(?:\s*\+|\s+or\s+more)`;
  const MIN = [
    String.raw`spend(?:ing)?\s+(?:a\s+(?:total|minimum)\s+of\s+)?(?:at\s+least\s+)?${USD}${MORE}?`,
    String.raw`min(?:imum|\.)?\s*(?:purchase|spend|order)?\s*(?:of\s+)?${USD}`,
    String.raw`(?:(?:purchases?|orders?|booking)\s+)?(?:of|on|over)\s+${USD}${MORE}`,
    USD + MORE,
  ].map(p => new RegExp(p, "i"));
  const CAP = new RegExp(String.raw`(?:up\s+to|max(?:imum|\.)?(?:\s+of)?|limit(?:\s+of)?)\s+(?:a\s+(?:total|max\w*)\s+of\s+)?${USD}`, "i");
  const REWARDS = [
    ["percent", /(\d+(?:\.\d+)?)\s*%/],
    ["fixed", new RegExp(USD)],
    ["points", /\+?(\d+(?:\.\d+)?)\s*x(?!\w)|\+?(\d[\d,]*)\s+(?:(?:bonus|extra|additional|membership|rewards|thankyou)\W*)*(?:points?|miles)\b/i],
  ];

  function num(value) {
    const text = String(value ?? "").replace(/[,$]/g, "").trim();
    return text && Number.isFinite(Number(text)) ? Number(text) : null;
  }

  /** -> { reward_type, reward_value, min_spend, max_reward }; unknown parts are null. */
  function parseReward(text) {
    let rest = clean(text);
    const out = { reward_type: null, reward_value: null, min_spend: null, max_reward: null };
    const without = m => rest.slice(0, m.index) + " " + rest.slice(m.index + m[0].length);
    for (const pattern of MIN) {
      const m = pattern.exec(rest);
      if (m) { out.min_spend = num(m[1]); rest = without(m); break; }
    }
    // "up to $20" is a cap only when some other reward is left once it is removed;
    // in "Up to $45 back" it is the reward itself.
    const cap = CAP.exec(rest);
    if (cap && REWARDS.some(([, pattern]) => pattern.test(without(cap)))) { out.max_reward = num(cap[1]); rest = without(cap); }
    const found = REWARDS.map(([type, pattern]) => ({ type, m: pattern.exec(rest) })).filter(f => f.m).sort((a, b) => a.m.index - b.m.index)[0];
    if (found) { out.reward_type = found.type; out.reward_value = num(found.m[1] ?? found.m[2]); }
    return out;
  }

  // --- dates ---------------------------------------------------------------
  const two = n => String(n).padStart(2, "0");
  const day = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const time = (d = new Date()) => `${day(d)}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  const utc = iso => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  const addDays = (iso, n) => new Date(utc(iso) + n * 864e5).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 864e5);

  const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
  const MON = `(?:${MONTHS.join("|")})[a-z]*\\.?`;
  const DATE = String.raw`(?:\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}(?:/\d{2,4})?|${MON}\s+\d{1,2}(?!\d)(?:st|nd|rd|th)?(?:,?\s+\d{4})?|\d{1,2}\s+${MON}\s+\d{4})`;
  const month = name => MONTHS.indexOf(name.slice(0, 3)) + 1;

  function build(year, mon, d, ref) {
    const make = y => { const iso = `${y}-${two(mon)}-${two(d)}`, t = utc(iso); return !Number.isNaN(t) && new Date(t).toISOString().startsWith(iso) ? iso : null; };
    if (year) return make(Number(year) < 100 ? Number(year) + 2000 : Number(year));
    const guess = make(Number(ref.slice(0, 4))); // no year given: the nearest sensible one
    return guess && guess >= addDays(ref, -60) ? guess : make(Number(ref.slice(0, 4)) + 1);
  }

  /** Accepts ISO dates and timestamps, epoch ms, US dates, "Dec 20", "7 days left", "tomorrow". */
  function parseDate(value, ref = day()) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number" || /^\d{12,13}$/.test(value)) { const d = new Date(Number(value)); return Number.isNaN(d.getTime()) ? null : day(d); }
    const text = clean(value).toLowerCase();
    let m = /^(\d{4}-\d{2}-\d{2})t(\d{2}):(\d{2}).*?(z|[+-]\d{2}:?\d{2})?$/.exec(text);
    // Midnight means "a date"; any other time with a zone is converted to local.
    if (m && m[4] && Number(m[2] + m[3])) { const d = new Date(text.toUpperCase()); if (!Number.isNaN(d.getTime())) return day(d); }
    if ((m = /(\d{4})-(\d{2})-(\d{2})/.exec(text))) return build(m[1], +m[2], +m[3], ref);
    if ((m = /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/.exec(text))) return build(m[3], +m[1], +m[2], ref);
    if ((m = new RegExp(String.raw`(${MON})\s+(\d{1,2})(?!\d)(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?`).exec(text))) return build(m[3], month(m[1]), +m[2], ref);
    if ((m = new RegExp(String.raw`(\d{1,2})\s+(${MON})\s+(\d{4})`).exec(text))) return build(m[3], month(m[2]), +m[1], ref);
    if ((m = /(\d{1,4})\s+days?\b/.exec(text))) return addDays(ref, +m[1]);
    if (text.includes("tomorrow")) return addDays(ref, 1);
    return text.includes("today") ? ref : null;
  }

  const EXPIRY = [String.raw`expir\w*|ends?|valid\s+(?:through|thru|until)`, "until|through|thru|by|before"]
    .map(words => new RegExp(String.raw`\b(?:${words})\b[^\n]{0,25}?\b(${DATE})`, "i"));
  /** First "expires/ends/until <date>" in free text; explicit expiry words win. */
  function findExpiry(text, ref) {
    for (const pattern of EXPIRY) { const m = pattern.exec(text); if (m) return parseDate(m[1], ref); }
    return null;
  }

  function merchantKey(name) {
    const plain = clean(name).toLowerCase().replace(/^www\.|\.(?:com|net|org|co|us)$/g, "");
    return plain.replace(/[^a-z0-9]+/g, "") || plain;
  }

  return { clean, num, parseReward, parseDate, findExpiry, merchantKey, DATE, day, time, addDays, daysBetween };
})();
