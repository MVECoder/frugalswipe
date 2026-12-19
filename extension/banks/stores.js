/* Shopping sites: Capital One Shopping, PayPal and Rakuten. Their offers are read from the page itself,
   not from its data requests, so there are no captures. Nothing is activated, added or saved. */
{
  const REWARD = /(\d\s*%|\$\s?\d)/;
  const texts = node => [...node.querySelectorAll("*")].filter(n => !n.children.length && !/^(SCRIPT|STYLE)$/.test(n.tagName))
    .map(n => n.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
  const tidy = value => (value ?? "").replace(/\s+/g, " ").trim();
  const store = key => ({ cfg: OFFERS_CONFIG.banks[key], parse: () => [], followUps: () => [], more: () => true });
  const finish = rows => offersLib.unique(rows.filter(o => o.merchant && REWARD.test(o.reward_text ?? "")),
    o => `${o.card_name}|${o.merchant}|${o.reward_text}`);

  const c1s = OFFERS_BANKS.capitaloneshopping = { ...store("capitaloneshopping"),
    parseDom(doc) {
      const { dom } = c1s.cfg, row = { card_name: c1s.cfg.name, status: "available" };
      const tiles = [...doc.querySelectorAll(dom.tile)].map(tile => {
        const merchant = tidy(tile.getAttribute("data-test-merchant-name")), lines = texts(tile);
        const headline = lines.find(t => REWARD.test(t) && /\bback\b/i.test(t)) ?? "";
        const cap = tidy(tile.textContent).match(/up to (\$[\d,]+) per purchase/i)?.[1];
        return { ...row, merchant, expires_on: lines.find(t => /\bnext \d+ days?\b|\b\d+ days? left\b/i.test(t)) ?? null,
          reward_text: headline.replace(` at ${merchant}`, "") + (cap ? `, up to ${cap} per purchase` : "") };
      });
      const top = [...doc.querySelectorAll(dom.top)].map(button => {
        const m = button.getAttribute("aria-label").match(/^View (.+) offer - (.+)$/);
        const cap = tidy(button.textContent).match(/\((\$[\d,]+) max\)/i)?.[1];
        return m ? { ...row, merchant: m[1], expires_on: null, reward_text: m[2] + (cap ? `, up to ${cap} per purchase` : "") } : {};
      });
      return finish([...tiles, ...top]);
    },
    signedOut: doc => doc.querySelector(c1s.cfg.dom.signIn),
  };

  const paypal = OFFERS_BANKS.paypal = { ...store("paypal"),
    parseDom(doc) {
      const known = [...doc.querySelectorAll(paypal.cfg.dom.tile)].map(card => {
        const lines = texts(card), at = lines.findIndex(t => REWARD.test(t));
        return { merchant: at > 0 ? lines[at - 1] : null, reward_text: lines[at], expires_on: lines.find(t => /\bexpires\b|days? left/i.test(t)) ?? null,
          status: lines.some(t => /^saved$/i.test(t)) ? "added" : "available" };
      });
      // Offers made for one person can come in other kinds of cards: anything that reads like an offer.
      const names = new Set(known.map(o => o.merchant));
      const others = offersLib.offersFromText(doc).filter(o => !names.has(o.merchant));
      return finish([...known, ...others].map(o => ({ ...o, card_name: paypal.cfg.name })));
    },
    /** For the log: how the page is built around its rewards. Names of elements only, no text from the page. */
    describe(doc) {
      const name = n => n.tagName.toLowerCase() + (n.dataset.cy ? `[${n.dataset.cy}]` : "") + (n.dataset.testid ? `[${n.dataset.testid.replace(/\d{3,}/g, "#")}]` : "");
      const path = n => { const out = []; for (let i = 0; n && i < 7; i++, n = n.parentElement) out.unshift(name(n)); return out.join(">"); };
      const count = {};
      for (const n of doc.querySelectorAll("body *")) if (!n.children.length && !/^(SCRIPT|STYLE)$/.test(n.tagName) && REWARD.test(n.textContent)) count[path(n)] = (count[path(n)] ?? 0) + 1;
      const frames = [...doc.querySelectorAll("iframe")].map(f => { try { return new URL(f.src).host; } catch { return "no address"; } });
      const shadows = [...doc.querySelectorAll("*")].filter(n => n.shadowRoot).map(n => n.tagName.toLowerCase());
      return `signed in: ${doc.querySelector(paypal.cfg.dom.state)?.textContent.match(/"isUserLoggedIn":\s*(\w+)/)?.[1] ?? "not stated"}; cards ${doc.querySelectorAll(paypal.cfg.dom.tile).length}; `
        + `rewards ${JSON.stringify(Object.entries(count).slice(0, 15))}; frames ${frames.join(" ")}; shadow ${[...new Set(shadows)].join(" ")}`;
    },
    signedOut: doc => /"isUserLoggedIn":\s*false/.test(doc.querySelector(paypal.cfg.dom.state)?.textContent ?? ""),
  };

  const rakuten = OFFERS_BANKS.rakuten = { ...store("rakuten"),
    parseDom(doc) {
      const { dom } = rakuten.cfg;
      const inStore = [...doc.querySelectorAll(dom.tile)].map(tile => {
        const lines = texts(tile);
        return { card_name: "Rakuten in-store", merchant: lines.find(t => !REWARD.test(t)), expires_on: null,
          reward_text: lines.find(t => REWARD.test(t) && !/^was\b/i.test(t)),
          status: /add|link|activ/i.test(tile.getAttribute("offerstatus") ?? "") ? "added" : "available" };
      });
      const online = [...doc.querySelectorAll(dom.online)].map(link => ({ card_name: "Rakuten online", status: "available", expires_on: null,
        merchant: tidy(link.getAttribute("aria-label") || link.querySelector("img")?.getAttribute("alt")).match(/^(?:Find out more at )?(.+?) - Rakuten/)?.[1],
        reward_text: texts(link).find(t => REWARD.test(t) && /cash back/i.test(t)) }));
      return finish([...inStore, ...online]);
    },
    signedOut: doc => doc.querySelector(rakuten.cfg.dom.signIn),
  };
}
