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
      // The overview shows a few of the same offers without saying for which card.
      const named = rows.filter(o => o.card_last4);
      return unique(named.length ? named : rows, o => `${o.card_last4}|${o.merchant}|${o.reward_text}`);
    },

    /** Open each card's offers in the page when the account list did not name them all.
        Returns what happened, as counts, for the log. */
    async visitCards(captures, { sleep, late }) {
      const byId = cards(captures);
      if (byId.size && ok(captures, "offers").every(c => byId.has(String(cardOf(c))))) return undefined;
      const sel = cfg.cards, all = q => [...document.querySelectorAll(q)], shown = () => fromLabel(document.querySelector(sel.shown)?.textContent)?.last4;
      const until = async (test, ms) => { for (let t = 0; t < ms && !late(); t += 300) { if (test()) return true; await sleep(300); } return Boolean(test()); };
      const press = node => ["mousedown", "mouseup", "click"].forEach(type => node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })));
      const tag = (from, label) => { for (const c of captures.slice(from)) c.cardLabel ??= label; };
      const closeList = async () => {
        const sheet = document.querySelector(sel.sheet);
        if (!sheet || !all(sel.option).length) return;
        const button = sheet.querySelector(sel.close);
        if (button) press(button);
        else sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
        await until(() => !all(sel.option).length, 2000);
      };
      const openList = async () => {
        if (!all(sel.option).length && document.querySelector(sel.shown)) press(document.querySelector(sel.shown));
        await until(() => all(sel.option).length, 4000);
        await sleep(500);
        return all(sel.option);
      };
      const settle = async from => { // the card's answers have come and stopped coming
        await until(() => captures.length > from, 8000);
        for (let n = -1; n !== captures.length && !late();) { n = captures.length; await sleep(1500); }
      };

      await until(shown, 8000);
      tag(0, document.querySelector(sel.shown)?.textContent);
      const labels = (await openList()).map(o => o.textContent);
      await closeList();
      const wanted = new Map(labels.map(l => [fromLabel(l)?.last4, l]).filter(([end]) => end));

      // Account ids are on the overview page, with each account's last four digits.
      location.hash = sel.overview;
      await until(() => all(sel.account).length, 15000);
      for (let n = -1; n !== all(sel.account).length && !late();) { n = all(sel.account).length; await sleep(1500); }
      const ids = new Map(all(sel.account).map(b => [fromLabel(b.textContent)?.last4, b.dataset.testid.match(/(\d+)$/)?.[1]]).filter(([end, id]) => end && id));

      const read = [], ends = wanted.size ? [...wanted.keys()] : [...ids.keys()];
      let listWorks = true;
      for (const end of ends) {
        if (late()) break;
        const from = captures.length;
        location.hash = ids.has(end) ? `${sel.hub}?accountId=${ids.get(end)}` : sel.hub;
        await until(() => shown() === end, 6000);
        if (shown() !== end && listWorks) { // Chase kept another card: pick it as a person would, once
          const option = (await openList()).find(o => fromLabel(o.textContent)?.last4 === end);
          if (option) press(option);
          listWorks = Boolean(option) && await until(() => shown() === end, 6000);
          await closeList();
        }
        if (shown() !== end) continue;
        await settle(from);
        tag(from, document.querySelector(sel.shown)?.textContent);
        read.push(captures.slice(from).filter(c => c.kind === "offers" && c.status === 200).length);
      }
      return `cards in list ${wanted.size}, accounts on overview ${ids.size}, opened ${read.length} of ${ends.length}, offer answers per card ${read.join("/")}`;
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
