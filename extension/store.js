/* The offers, kept in chrome.storage.local under "data". These functions change the state object they are given;
   only the service worker saves it, one change at a time. */
globalThis.offersStore = (() => {
  const { clean, num, parseReward, parseDate, merchantKey, day, time, addDays, daysBetween } = offersText;
  const STORES = ["capitaloneshopping", "paypal", "rakuten"]; // their rates change daily and mostly have no end date
  const empty = () => ({ offers: [], sources: {}, emails: {}, nextId: 1 });

  /** Fill gaps from the issuer's wording. who + what = the dedup key. Throws when there is no merchant or reward. */
  function normalizeOffer(source, raw, seenAt) {
    const merchant = clean(raw.merchant).replaceAll("\n", " "), text = clean(raw.reward_text).replaceAll("\n", " ") || null;
    if (!merchant) throw new Error("offer has no merchant");
    const parsed = parseReward(text);
    let type = raw.reward_type, value = num(raw.reward_value);
    if (!["percent", "fixed", "points"].includes(type) || value === null) [type, value] = [parsed.reward_type, parsed.reward_value];
    if (!text && value === null) throw new Error("offer has no reward");
    const min = num(raw.min_spend) || parsed.min_spend, last4 = String(raw.card_last4 ?? "").replace(/\D/g, "").slice(-4) || null, card = clean(raw.card_name) || null;
    return {
      source, card_name: card, card_last4: last4, merchant: merchant.slice(0, 200),
      reward_type: type, reward_value: value, min_spend: min, max_reward: num(raw.max_reward) || parsed.max_reward,
      expires_on: parseDate(raw.expires_on, seenAt.slice(0, 10)), status: raw.status === "added" ? "added" : "available",
      first_seen: seenAt, last_seen: seenAt, source_url: /^https?:\/\//.test(raw.source_url ?? "") ? raw.source_url : null, reward_text: text?.slice(0, 300) ?? null,
      who: [source, last4 ?? (card ?? "").toLowerCase(), merchantKey(merchant)].join("|"), what: value === null ? `text:${text.toLowerCase()}` : `${type}:${value}:${min ?? 0}`,
    };
  }

  /** Same offer = same key and same expiry. "N days left" wording can shift a computed date by a day and
      some pages omit the date, so a one-day difference or a missing date also matches. */
  function findMatch(rows, o) {
    const live = rows.filter(r => r.status !== "expired");
    return rows.find(r => r.expires_on === o.expires_on)
      ?? live.find(r => o.expires_on && r.expires_on && Math.abs(daysBetween(o.expires_on, r.expires_on)) <= 1)
      ?? live.find(r => !o.expires_on || !r.expires_on);
  }

  /** Insert or refresh offers. A bad offer is skipped and counted, never fatal. */
  function saveOffers(state, source, offers, seenAt = time()) {
    const result = { new: 0, updated: 0, skipped: 0 }, byWho = new Map();
    for (const o of state.offers) if (o.source === source) byWho.set(o.who, [...(byWho.get(o.who) ?? []), o]);
    for (const raw of offers) {
      let o;
      try { o = normalizeOffer(source, raw, seenAt); } catch { result.skipped++; continue; }
      const rows = byWho.get(o.who) ?? [], match = findMatch(rows.filter(r => r.what === o.what), o);
      if (match) {
        // An email can't know that an offer was added; "used" is the person's own mark.
        if (match.status !== "used" && !(match.status === "added" && source === "email")) match.status = o.status;
        match.expired_at = null;
        if (o.last_seen > match.last_seen) match.last_seen = o.last_seen;
        if (o.first_seen < match.first_seen) match.first_seen = o.first_seen;
        match.expires_on ??= o.expires_on;
        for (const field of ["card_name", "max_reward", "reward_text", "source_url"]) match[field] = o[field] ?? match[field];
        result.updated++;
      } else {
        o.id = state.nextId++;
        state.offers.push(o);
        rows.push(o);
        byWho.set(o.who, rows);
        result.new++;
      }
      // Without an end date, a site's newest rate for a merchant on a card replaces its earlier one.
      if (source !== "email" && !o.expires_on) for (const r of rows)
        if (r.what !== o.what && !r.expires_on && r.status === "available" && r.last_seen < o.last_seen) Object.assign(r, { status: "expired", expired_at: o.last_seen.slice(0, 10) });
    }
    return result;
  }

  /** After a complete scan of a shopping site: undated rates it no longer lists are over. */
  function retireUnseen(state, source, seenAt) {
    const gone = state.offers.filter(o => o.source === source && o.status === "available" && !o.expires_on && o.last_seen < seenAt);
    for (const o of gone) Object.assign(o, { status: "expired", expired_at: seenAt.slice(0, 10) });
    return gone.length;
  }

  function markSource(state, source, error = null) {
    const row = state.sources[source] ??= { last_ok: null, last_attempt: null, last_error: null };
    row.last_attempt = time();
    row.last_error = error?.slice(0, 300) ?? null;
    if (!error) row.last_ok = row.last_attempt; // after an error the last good time and every offer stay
  }

  /** Expire by date (or, with no date, when long unseen); delete after the grace period. */
  function housekeeping(state, { noExpiryDays, purgeAfterDays }, today = day()) {
    for (const o of state.offers) {
      if (o.status !== "available" && o.status !== "added") continue;
      const last = o.expires_on ?? addDays(o.last_seen, noExpiryDays);
      if (last < today) Object.assign(o, { status: "expired", expired_at: last });
    }
    const cutoff = addDays(today, -purgeAfterDays);
    state.offers = state.offers.filter(o => !(o.status === "expired" && o.expired_at < cutoff) && !(o.status === "used" && (o.expires_on ?? o.last_seen.slice(0, 10)) < cutoff));
  }

  /** Store what a scan (or plain browsing) read from one source. Returns a line for the log. */
  function receive(state, { source, offers, error, complete }, limits) {
    // Opening a bank's page without a scan may not tell the card. Those offers are already listed under their cards.
    if (state.offers.some(o => o.source === source && o.card_last4 && o.status !== "expired")) offers = offers.filter(o => !o || o.card_last4);
    const seenAt = time(), result = saveOffers(state, source, offers, seenAt);
    if (!error && offers.length && result.skipped === offers.length) error = `all ${result.skipped} offers were unreadable`;
    if (STORES.includes(source) && complete && offers.length && !error) result.ended = retireUnseen(state, source, seenAt);
    // Every offer names its card: earlier copies without a card are duplicates.
    if (offers.length && offers.every(o => o?.card_last4)) state.offers = state.offers.filter(o => o.source !== source || o.card_last4 || o.status === "used");
    markSource(state, source, error);
    housekeeping(state, limits);
    return `${source}: ${Object.entries(result).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ") || "nothing read"}${error ? `; error: ${error}` : ""}`;
  }

  /** For the dashboard: every offer with the merchant's display name, soonest end first. */
  function list(state) {
    const names = offersMerchants.displayNames(state.offers);
    return state.offers.map(o => ({ ...o, merchant: names.get(offersMerchants.same(o.merchant)), merchant_as_given: o.merchant }))
      .sort((a, b) => (a.expires_on ?? "9999").localeCompare(b.expires_on ?? "9999") || a.merchant.localeCompare(b.merchant));
  }

  function status(state, source, staleAfterHours) {
    const row = state.sources[source] ?? { last_ok: null, last_attempt: null, last_error: null };
    return { source, ...row, count: state.offers.filter(o => o.source === source && o.status !== "expired").length,
      stale: Boolean(row.last_attempt && (row.last_error || (row.last_ok ?? "") < time(new Date(Date.now() - staleAfterHours * 36e5)))) };
  }

  return { STORES, empty, saveOffers, retireUnseen, markSource, housekeeping, receive, list, status };
})();
