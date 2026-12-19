/* Chase: the offer list is per card; the card is named only in the request's path-params header. */
OFFERS_BANKS.chase = (() => {
  const { pick, last4, ok, unique } = offersLib;
  const cfg = OFFERS_CONFIG.banks.chase;

  const params = c => { try { return JSON.parse(c.headers?.["path-params"] ?? "null"); } catch { return null; } };
  const cardOf = c => params(c)?.primaryDigitalAccountIdentifierList?.[0] ?? null;
  const cards = captures => new Map(ok(captures, "accounts").flatMap(c => c.json.accounts ?? [])
    .filter(a => a.groupType === "CARD" && !a.detail?.closed)
    .map(a => [String(a.id), { name: pick(a, "nickname", "productDescription") ?? "Chase", last4: last4(a.mask) }]));
  /** "Freedom (...1234)" or "Freedom...1234", from the page's own card list. */
  const fromLabel = label => {
    const m = (label ?? "").replace(/\s+/g, " ").match(/^(.*?)\s*\(?\s*(?:\.{2,}|\u2026|\*+)\s*(\d{4})\b/);
    return m ? { name: m[1].trim() || "Chase", last4: m[2] } : undefined;
  };
  /** Every [offer, its group, its capture], newest status last. */
  const all = captures => ok(captures, "offers").flatMap(c => (c.json.customerOffers ?? []).flatMap(g => (g.offers ?? []).map(o => [o, g, c])));

  return {
    parse(captures) {
      const byId = cards(captures);
      const rows = all(captures).map(([o, , c]) => {
        const option = pick(o, "offerDetails.offerOptions")?.[0] ?? {};
        const card = byId.get(String(cardOf(c))) ?? fromLabel(c.cardLabel);
        return {
          merchant: pick(o, "merchantDetails.merchantName", "offerDetails.merchantName", "offerDetails.offerTitle"),
          reward_text: pick(o, "offerDisplayDetails.offerHeaderText", "offerDisplayDetails.shortMessageText"),
          min_spend: option.minimumSpendingAmount || null, max_reward: option.maximumRewardOfferAmount || null,
          expires_on: pick(o, "offerDetails.offerEndTimestamp"),
          status: o.offerStatusName === "ACTIVATED" ? "added" : "available",
          card_name: card?.name ?? "Chase", card_last4: card?.last4 ?? null,
        };
      }).filter(o => o.merchant);
      return unique(rows, o => `${o.card_last4}|${o.merchant}|${o.reward_text}`);
    },

    /** Pick the cards in the page's list only if the account list did not name them all. */
    wantsCardMenu(captures) {
      const byId = cards(captures);
      return !byId.size || ok(captures, "offers").some(c => !byId.has(String(cardOf(c))));
    },

    followUps(captures) {
      if (!captures.some(c => c.kind === "accounts")) return [{
        url: cfg.urls.accounts, method: "POST", body: "refresh=false",
        headers: { ...cfg.headers, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      }];
      const reads = captures.filter(c => c.kind === "offers" && params(c));
      const sample = reads.find(c => c.status === 200);
      if (!sample) return [];
      const own = params(sample), numeric = typeof cardOf(sample) === "number";
      const done = new Set(reads.map(c => String(cardOf(c))));
      // Repeat the page's own read once for each card it has not shown.
      return [...cards(captures).keys()].filter(id => !done.has(id)).map(id => ({
        url: `${sample.path}?${cfg.offersQuery}`,
        headers: { ...cfg.headers, Accept: "application/json, text/plain, */*",
          "path-params": JSON.stringify({ ...own, primaryDigitalAccountIdentifierList: [numeric ? Number(id) : id] }) },
      }));
    },
  };
})();
