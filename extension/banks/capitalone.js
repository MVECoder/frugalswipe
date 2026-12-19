/* Capital One: a paged feed per account on capitaloneoffers.com, plus the "Added to Card" list,
   which is only on the page itself. */
OFFERS_BANKS.capitalone = (() => {
  const { pick, last4, ok, unique } = offersLib;
  const cfg = OFFERS_CONFIG.banks.capitalone;
  const accountOf = c => decodeURIComponent(c.path.split("/feed/")[1] ?? "");
  const accounts = captures => ok(captures, "accounts").flatMap(c => Array.isArray(c.json) ? c.json : []).filter(a => a.accountReferenceId);
  const fromDomain = domain => domain.replace(/^www\./i, "").replace(/\.(com|net|org|co|io|shop|store|travel|us)$/i, "")
    .replace(/[-_]+/g, " ").replace(/\b\w/g, ch => ch.toUpperCase());

  function tiles(value, out = []) {
    if (value?.merchantTLD && value.buttonText) { if (/\d/.test(value.buttonText)) out.push(value); } // "Shop Now" names no reward
    else if (value && typeof value === "object") Object.values(value).forEach(v => tiles(v, out));
    return out;
  }

  return {
    parse(captures) {
      const byId = new Map(accounts(captures).map(a => [a.accountReferenceId, a]));
      const rows = ok(captures, "feed").flatMap(c => tiles(c.json.data).map(t => {
        const account = byId.get(accountOf(c));
        return { merchant: pick(t, "merchantDisplayName") ?? fromDomain(t.merchantTLD), reward_text: t.buttonText, expires_on: pick(t, "expirationDate"),
          status: "available", card_name: pick(account, "productName") ?? "Capital One", card_last4: last4(account?.last4) };
      }));
      return unique(rows, o => `${o.card_last4}|${o.merchant}|${o.reward_text}`);
    },

    /** For the log: where in the feed the offers sit, to tell single offers from groups. Field names and counts only. */
    describe(doc, captures) {
      const count = {};
      const walk = (v, path, parent) => {
        if (v?.merchantTLD && v.buttonText) { const key = `${path}{${Object.keys(v).join(",")}} in {${parent}}`; count[key] = (count[key] ?? 0) + 1; }
        else if (Array.isArray(v)) v.forEach(x => walk(x, `${path}[]`, parent));
        else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${/\d{3}/.test(k) ? "#" : k}`, Object.keys(v).map(n => /\d{3}/.test(n) ? "#" : n).slice(0, 25).join(","));
      };
      for (const c of ok(captures, "feed")) walk(c.json.data, "data", "");
      return `offers by place: ${JSON.stringify(count).slice(0, 3500)}`;
    },

    followUps(captures) {
      if (!captures.some(c => c.kind === "accounts")) return [{ url: cfg.urls.accounts, headers: { Accept: "application/json" } }];
      const here = new URL(location.href).searchParams, next = [];
      for (const { accountReferenceId: id } of accounts(captures)) {
        const pages = captures.filter(c => c.kind === "feed" && accountOf(c) === id), last = pages.at(-1);
        if (last && (last.status !== 200 || !last.json?.cursor || pages.length >= cfg.maxPages)) continue;
        const query = new URLSearchParams({ numberOfColumnsInGrid: "5", viewInstanceId: here.get("viewInstanceId") ?? "",
          contentSlug: here.get("initialContentSlug") ?? here.get("contentSlug") ?? "ease-web-l1", ...(last && { cursor: last.json.cursor }) });
        next.push({ url: `${cfg.urls.feed}${encodeURIComponent(id)}?${query}`, headers: { Accept: "application/json" } });
      }
      return next;
    },

    /** Offers visible on the page: the added ones, and the feed too if its JSON was never seen. */
    parseDom(doc, haveFeed) {
      const label = [...doc.querySelectorAll("button")].map(b => b.textContent.trim()).find(t => /\.{3}\s*\d{4}$/.test(t)) ?? "";
      const card = { card_name: label.replace(/\s*\.{3}\s*\d{4}$/, "") || "Capital One", card_last4: last4(label) };
      const read = (node, status) => {
        const texts = [...node.querySelectorAll("*")].filter(n => !n.children.length).map(n => n.textContent.trim()).filter(Boolean);
        return { ...card, status, merchant: node.querySelector("img")?.getAttribute("alt")?.replace(/\s+(In-Store|Online)$/i, ""),
          reward_text: texts.find(t => /\d\s*%|\$\d|\dx\b|miles/i.test(t)), expires_on: texts.find(t => /days? left|expires|tomorrow|today/i.test(t)) };
      };
      const heading = [...doc.querySelectorAll("h1, h2, h3")].find(h => h.textContent.trim().startsWith(cfg.dom.addedHeading));
      const added = [...(heading?.closest("section")?.querySelectorAll(cfg.dom.inner) ?? [])].map(n => read(n, "added"));
      const feed = haveFeed ? [] : [...doc.querySelectorAll(`${cfg.dom.tile} ${cfg.dom.inner}`)].map(n => read(n, "available"));
      return [...feed, ...added].filter(o => o.merchant && o.reward_text);
    },
  };
})();
