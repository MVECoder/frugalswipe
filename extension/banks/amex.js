/* Amex: offers are per card. The card list comes from /member, each card's offers from the offers hub. */
OFFERS_BANKS.amex = (() => {
  const { pick, last4, ok, unique } = offersLib;
  const cfg = OFFERS_CONFIG.banks.amex;
  const json = { "Content-Type": "application/json", Accept: "application/json" };
  const isAdded = status => /^(enrolled|added)$/i.test(status ?? "");

  const cards = captures => ok(captures, "member").flatMap(c => c.json.accounts ?? [])
    .flatMap(a => [a, ...(a.supplementary_accounts ?? [])])
    .filter(a => a.account_token && !/cancel|closed/i.test(JSON.stringify(pick(a, "status.account_status", "account_status", "status") ?? "")))
    .map(a => ({
      id: a.account_token,
      name: pick(a, "product.description", "product.name", "account.product.description") ?? "American Express",
      last4: last4(pick(a, "account.display_account_number", "display_account_number", "account.account_number")),
    }));

  const page = (data, list, key) => pick(data, `${list}.offersList`)?.[key] ?? [];

  function rawOffers(captures) {
    const hub = ok(captures, "hub").flatMap(c => {
      const key = c.request?.offerPage ?? "page1";
      return [
        ...page(c.json, "recommendedOffers", key).map(o => [o, false]),
        ...[...page(c.json, "addedToCard", key), ...page(c.json, "addedToCardViewAll", "page1")].map(o => [o, true]),
      ].filter(([o]) => o.offerType === "MERCHANT").map(([o, added]) => ({
        card: c.request?.accountNumberProxy, offerId: o.offerId, merchant: pick(o, "title", "merchantName"), reward_text: o.shortDescription,
        expires_on: pick(o, "expiration.text", "expiration.date", "expirationDate"),
        status: added || isAdded(pick(o, "enrollmentDetails.status")) ? "added" : "available",
      }));
    });
    const list = ok(captures, "list").flatMap(c => (c.json.offers ?? []).filter(o => o.type === "MERCHANT").map(o => ({
      card: c.request?.accountNumberProxy, offerId: pick(o, "id", "source_id"), merchant: o.name, reward_text: o.short_description,
      expires_on: o.expiry_date, status: isAdded(o.status) ? "added" : "available",
    })));
    return unique([...list, ...hub], o => `${o.card}|${o.merchant}|${o.reward_text}`);
  }

  return {
    parse(captures) {
      const byId = new Map(cards(captures).map(c => [c.id, c]));
      return rawOffers(captures).map(({ card, offerId, ...offer }) => ({
        ...offer, card_name: byId.get(card)?.name ?? "American Express", card_last4: byId.get(card)?.last4 ?? null }));
    },

    /** Next read requests, until every card's pages and added list were read. */
    followUps(captures) {
      if (!captures.some(c => c.kind === "member")) return [{ url: cfg.urls.member, headers: { Accept: "application/json" } }];
      const read = body => ({ url: cfg.urls.hub, method: "POST", headers: json, body: JSON.stringify({ ...body, locale: "en-US" }) });
      const asked = new Map(captures.filter(c => c.kind === "hub").map(c =>
        [`${c.request?.accountNumberProxy}|${c.request?.requestType}|${c.request?.offerPage ?? ""}`, c]));
      const next = [];
      for (const { id } of cards(captures)) {
        for (let n = 1; n <= cfg.maxPages; n++) {
          const done = asked.get(`${id}|OFFERSHUB_LANDING|page${n}`);
          if (!done) next.push(read({ accountNumberProxy: id, requestType: "OFFERSHUB_LANDING", offerPage: `page${n}` }));
          if (!done || done.status !== 200 || !page(done.json, "recommendedOffers", `page${n}`).length) break;
        }
        if (!asked.has(`${id}|ADDEDTOCARD_LANDING|`)) next.push(read({ accountNumberProxy: id, requestType: "ADDEDTOCARD_LANDING" }));
      }
      return next;
    },
  };
})();
