/* Helpers shared by the bank parsers. Reward wording and dates are interpreted by the local
   service (cashback_hub/normalize.py), so parsers only pick fields out of the page's data. */
globalThis.OFFERS_BANKS = {};

globalThis.offersLib = {
  /** First non-empty value among dotted paths: pick(o, "a.b", "c") */
  pick(obj, ...paths) {
    for (const path of paths) {
      const value = path.split(".").reduce((o, key) => o?.[key], obj);
      if (value !== undefined && value !== null && value !== "") return value;
    }
    return null;
  },

  last4(value) {
    const digits = String(value ?? "").match(/\d+(?!.*\d)/)?.[0] ?? "";
    return digits.length >= 4 ? digits.slice(-4) : null;
  },

  ok(captures, kind) {
    return captures.filter(c => c.kind === kind && c.status === 200 && c.json);
  },

  /** Later items win, so a re-read after adding shows the new status. */
  unique(offers, key) {
    return [...new Map(offers.map(o => [key(o), o])).values()];
  },

  /** Last resort when no JSON was seen: the smallest blocks of text that look like one offer. */
  offersFromText(doc) {
    const reward = /(\d+(\.\d+)?%|\$\d[\d,.]*)\s*(cash )?back|earn \$\d|\b\d+X (points|miles)/i;
    const noise = /^(add|added|activate|new|view|see|details|online|in.store|save|expir|ends|\d+ days?)\b|^[\W\d]*$/i;
    const lines = node => (node.innerText ?? node.textContent ?? "").split("\n").map(s => s.trim()).filter(Boolean);
    const blocks = [...doc.querySelectorAll("li, article, button, a, [role='button'], [role='listitem'], [data-testid], [class*='tile' i], [class*='offer' i]")]
      .filter(node => { const l = lines(node); return l.length >= 2 && l.length <= 8 && l.join(" ").length <= 300 && reward.test(l.join(" ")); });
    const smallest = blocks.filter(node => !blocks.some(other => other !== node && node.contains(other)));
    return smallest.map(node => {
      const l = lines(node);
      return {
        merchant: l.find(s => !reward.test(s) && !noise.test(s)),
        reward_text: l.find(s => reward.test(s)) ?? l.join(" ").match(reward)?.[0],
        expires_on: l.find(s => /expir|ends|days? left|\d\/\d/i.test(s)),
        status: l.some(s => /^(added|activated)\b/i.test(s)) ? "added" : "available",
      };
    }).filter(o => o.merchant);
  },
};
