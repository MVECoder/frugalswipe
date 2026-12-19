/* Reads offers out of issuer emails. The optional service fetches the mails; their wording is interpreted here.
   outcome: parsed    at least one offer found
            ignored   recognisably not a merchant offer (referral, rewards check, order confirmation...)
            unparsed  might be an offer but no merchant + reward could be read; listed with a link
   senders.json lists the senders. layout says how "merchant / reward" line pairs are ordered in a sender's
   offer grids (null = only full sentences are trusted). */
globalThis.offersMail = (() => {
  const { clean, parseDate, findExpiry, merchantKey, DATE } = offersText, raw = String.raw;

  // Subjects that use offer words but are not merchant offers.
  const IGNORE_SUBJECT = /^success!|\brefer(?:ral|red|s)?\b|rewards check|is on (?:the|its) way|order confirmation|statement is|payment|recent account activity|action recommended|points dashboard|credit limit|security alert|fraud/i;
  const AMT = raw`(?:up\s+to\s+)?(?:\$\s?\d[\d,]*(?:\.\d+)?|\d+(?:\.\d+)?\s?%)`;
  const KIND = raw`(?:cash\s+)?(?:back|in\s+rewards|rewards|statement\s+credit|off)`;
  const M = raw`(?<m>[^\n]{2,80}?)(?=\s*(?:[.!*,;:|](?:\s|$)|\n|$)|\s+(?:now|when|with\s+your|by\s+using|until|through|before|for\s+you|and\s+(?:get|earn)|online\s+(?:by|with))\b)`;
  const SPEND = raw`spend\s+\$[\d,.]*\d(?:\s+or\s+more|\+)?`, GET = raw`(?:get|earn|receive)\s+(?:an?\s+)?`, UP_TO = raw`(?:,?\s+up\s+to\s+\$[\d,.]*\d)?`;
  const PATTERNS = [
    raw`(?<r>${SPEND}[^\n.]{0,60}?\b${GET}${AMT}(?:\s+${KIND})?${UP_TO})[^\n.]{0,60}?\s(?:at|from|with)\s+${M}`,
    raw`${SPEND}\s+(?:at|with)\s+(?<m>[^\n,]{2,60}?),?\s+(?:and\s+)?${GET}${AMT}(?:\s+${KIND})?`,
    raw`(?<r>${AMT}\s+off\s[^\n]{0,90}?\$[\d,]*\d\s+or\s+more)\s+(?:through|at|with)\s+${M}`,
    raw`(?<r>${AMT}\s+${KIND}${UP_TO})(?:\s+[^\n.]{0,60}?)?\s(?:at|from|with)\s+${M}`,
  ].map(p => new RegExp(p, "gi"));
  const NOT_A_MERCHANT = /^(?:any|all|select|your|the\s+provided|a|an|our|this|these|participating|eligible|checkout|no|each|least|up|you|you'll|you've|you're)\b|^\W*$|\$|%/i;
  const REWARD_LINE = new RegExp(raw`^(?:earn\s+)?(${AMT}\s+(?:cash\s+)?back)$`, "i");
  const SPEND_AFTER = new RegExp(raw`[^\n.]{0,40}?\b${SPEND}`, "iy");
  const CARD = /(?:ending\s+in:?|visa|mastercard|card|account)\s*(?:ending\s+in:?)?\s*[.\u2022*x]*\s*(\d{4,5})\b/gi;
  const TOP = new RegExp(raw`Today's Top Offers(.*?)Rewards offer ends on (${DATE})`, "is");

  function tidy(text) {
    return clean(text).split("\n").map(line => line.trim()).filter(Boolean).join("\n")
      .replace(/\n(?=(?:cash )?back\b)/gi, " ")   // "6%\nback at Dell"
      .replace(/(?<=back)\n(?=at )/gi, " ");      // "5% back\nat Lowe's"
  }

  function cardOf(text, senderName, rule) {
    // A ThankYou "member ID" is not a card.
    const m = [...text.matchAll(CARD)].find(c => !text.slice(text.lastIndexOf("\n", c.index) + 1, c.index + c[0].length).toLowerCase().includes("member id"));
    const name = clean(senderName).split("|").pop().trim(); // "Capital One Business | Spark Cash Plus"
    return { card_name: name && (senderName.includes("|") || /\bcard\b/i.test(name)) ? name : rule.card, card_last4: m?.[1].slice(-4) ?? null };
  }

  function extractOffers(subject, text, senderName, rule, ref) {
    const full = `${subject}\n${text}`, card = cardOf(full, senderName, rule), offers = new Map();
    // The headline offers of a Capital One Shopping mail ("Today's Top Offers") end earlier than the rest.
    const top = TOP.exec(text), expires = findExpiry(top ? full.replaceAll(top[0], "") : full, ref);

    const add = (merchant, reward, expiry = expires) => {
      const name = merchant.replace(/^[\s"'-]+|[\s"'-]+$/g, ""), key = merchantKey(name);
      if (name.length < 2 || NOT_A_MERCHANT.test(name) || offers.has(key)) return; // first mention wins: the headline comes before the terms
      offers.set(key, { merchant: name, reward_text: reward.replace(/\s+/g, " ").trim(), expires_on: expiry, ...card });
    };

    if (top) for (const m of top[1].matchAll(PATTERNS.at(-1))) add(m.groups.m, m.groups.r, parseDate(top[2], ref));

    // Body first: it has the caps and minimums that a subject line leaves out.
    for (const source of [text, subject]) for (const pattern of PATTERNS) for (const m of source.matchAll(pattern)) {
      const reward = m.groups.r ?? m[0];
      SPEND_AFTER.lastIndex = m.index + m[0].length; // "$30 back at Foo when you spend $150"
      add(m.groups.m, reward + (/spend/i.test(reward) ? "" : SPEND_AFTER.exec(source)?.[0] ?? ""));
    }

    if (rule.layout) {
      const lines = text.split("\n"), step = rule.layout === "reward_first" ? 1 : -1;
      lines.forEach((line, i) => {
        const m = REWARD_LINE.exec(line), neighbour = lines[i + step];
        if (m && neighbour && neighbour.length <= 60 && !REWARD_LINE.test(neighbour) && !/^(?:at |was |view |today's )/i.test(neighbour)) add(neighbour, m[1]);
      });
    }
    return [...offers.values()];
  }

  /** mail: { sender, name, subject, received, text } */
  function parse(mail, senders) {
    const domain = mail.sender.split("@").pop().toLowerCase(), subject = clean(mail.subject).replaceAll("\n", " ");
    const rule = senders.find(s => domain === s.domain || domain.endsWith(`.${s.domain}`));
    if (!rule) return { outcome: "ignored", reason: "unknown sender", offers: [] };
    const other = IGNORE_SUBJECT.exec(subject);
    if (other) return { outcome: "ignored", reason: `not a merchant offer (${other[0].toLowerCase()})`, offers: [] };
    const offers = extractOffers(subject, tidy(mail.text), mail.name, rule, mail.received.slice(0, 10));
    return offers.length ? { outcome: "parsed", reason: null, offers } : { outcome: "unparsed", reason: "no merchant and reward found", offers };
  }

  /** Store the offers of newly fetched mails, and which mails could not be read. days = how far back the service looks. */
  function receive(state, mails, senders, days = 120) {
    const counts = { parsed: 0, unparsed: 0, ignored: 0, offers: 0 };
    for (const mail of mails) { // one odd message must not stop the others
      let result = { outcome: "unparsed", reason: mail.error, offers: [] };
      try { if (!mail.error) result = parse(mail, senders); } catch (e) { result.reason = `error: ${e.message}`; }
      counts.offers += offersStore.saveOffers(state, "email", result.offers.map(o => ({ ...o, source_url: mail.link })), mail.received).new;
      counts[result.outcome]++;
      state.emails[mail.id] = { received: mail.received, sender: mail.sender, subject: mail.subject, link: mail.link, outcome: result.outcome, reason: result.reason, ends: result.offers.map(o => o.expires_on) };
    }
    const oldest = offersText.addDays(offersText.day(), -days - 60); // long out of the service's reach
    for (const [id, mail] of Object.entries(state.emails)) if (mail.received < oldest) delete state.emails[id];
    return counts;
  }

  /** Mails whose offers all have an end date that has passed, and that have no label yet. */
  const ended = (state, today = offersText.day()) => Object.entries(state.emails)
    .filter(([, m]) => m.outcome === "parsed" && !m.labeled && m.ends.length && m.ends.every(end => end && end < today)).map(([id]) => id);

  return { parse, receive, ended };
})();
