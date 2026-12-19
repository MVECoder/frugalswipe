/* Bank of America: offers are per customer, not per card, and load in pages of 24 while scrolling. */
OFFERS_BANKS.bofa = (() => {
  const { pick, ok, unique } = offersLib;
  return {
    parse(captures) {
      const details = new Map(ok(captures, "details").map(c => c.json.offer).filter(Boolean).map(o => [o.offer_id, o]));
      const listed = ok(captures, "search").flatMap(c => c.json.offers ?? []).map(o => ({ ...o, ...details.get(o.offer_id) }));
      return unique([...details.values(), ...listed], o => o.offer_id).filter(o => o.merchant_name).map(o => {
        const percent = o.reward_type === "PERCENTAGE";
        const value = o.display_currency && o.display_currency !== "CASH" ? null : pick(o, percent ? "reward_rate" : "reward_value");
        return {
          merchant: o.merchant_name, reward_text: pick(o, "headline") ?? (value && (percent ? `${value}% cash back` : `$${value} cash back`)),
          reward_type: value ? (percent ? "percent" : "fixed") : null, reward_value: value,
          min_spend: o.minimum_spend ?? null, max_reward: o.maximum_reward_per_transaction ?? null,
          expires_on: o.expiration_date ?? null, status: o.is_activated ? "added" : "available", card_name: "Bank of America",
        };
      });
    },
    followUps: () => [],
    /** Are there offers the page has not loaded yet? Used while scrolling. */
    more(captures) {
      const pages = ok(captures, "search"), total = pages.at(-1)?.json.total ?? 0;
      return new Set(pages.flatMap(c => c.json.offers ?? []).map(o => o.offer_id)).size < total;
    },
  };
})();
