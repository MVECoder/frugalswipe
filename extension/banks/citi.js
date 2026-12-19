/* Citi: the request body names the account; the answer carries a label per card ("Double Cash - 1234"). */
OFFERS_BANKS.citi = (() => {
  const { pick, last4, ok, unique } = offersLib;

  function cards(captures) {
    const map = new Map();
    for (const c of ok(captures, "offers")) for (const art of c.json.cardArtDetails ?? []) {
      const label = art.displayProductName ?? "", id = pick(art, "accountId", "cardAccountId");
      if (id) map.set(id, { name: label.replace(/\s*-\s*\d+.*$/, "").trim() || "Citi", last4: last4(label.match(/-\s*(\d+)/)?.[1]) });
    }
    for (const c of ok(captures, "accounts")) for (const a of c.json.creditCardAccount?.accountDetails ?? [])
      if (a.accountId && !map.has(a.accountId)) map.set(a.accountId, { name: pick(a, "productName", "accountName") ?? "Citi", last4: last4(a.displayAccountNumber) });
    return map;
  }

  return {
    parse(captures) {
      const byId = cards(captures), only = byId.size === 1 ? [...byId.values()][0] : null;
      const rows = ok(captures, "offers").flatMap(c => (c.json.merchantOffers ?? []).flatMap(g => g.offers ?? []).map(o => {
        const card = byId.get(c.request?.accountId) ?? only;
        return {
          merchant: pick(o, "merchantName"), reward_text: o.offerTitle, expires_on: o.offerEndDate,
          status: o.enrollmentStatus === "ENROLLED" || o.offerStatus === "ENROLLED" || o.enrolled === true ? "added" : "available",
          card_name: card?.name ?? "Citi", card_last4: card?.last4 ?? null,
        };
      })).filter(o => o.merchant);
      return unique(rows, o => `${o.card_last4}|${o.merchant}|${o.reward_text}`);
    },
    followUps: () => [],
  };
})();
