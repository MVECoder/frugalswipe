/* Runs on the bank pages. Normal browsing: whatever offers the page loads are passed on.
   During a scan: also asks for the other cards/pages, scrolls, then reports. */
(() => {
  const bankKey = offersBankForHost(location.hostname);
  if (!bankKey) return;
  const cfg = OFFERS_CONFIG.banks[bankKey], bank = OFFERS_BANKS[bankKey];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const captures = [], waiting = new Map();
  let scanning = false, timer = null, nextId = 1, deadline = Infinity;
  let reachedEnd = true; // false when a list was still growing as time ran out
  const late = () => Date.now() > deadline; // stop early enough to still report what was read

  // Whichever of hook.js and this script runs first, the hook gets its settings.
  const configureHook = () => document.dispatchEvent(new CustomEvent("offers-config",
    { detail: JSON.stringify({ capture: cfg.capture ?? {}, captureHeaders: cfg.captureHeaders, urls: cfg.urls }) }));
  document.addEventListener("offers-config-wanted", configureHook);
  configureHook();

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.offersHook === "capture") {
      captures.push(event.data.capture);
      if (!scanning) { clearTimeout(timer); timer = setTimeout(passive, OFFERS_CONFIG.settleMs); }
    } else if (event.data?.offersHook === "done") {
      waiting.get(event.data.id)?.(event.data.status);
      waiting.delete(event.data.id);
    }
  });

  const request = req => new Promise(resolve => {
    const id = nextId++;
    waiting.set(id, resolve);
    setTimeout(() => { waiting.delete(id); resolve(0); }, 30000);
    window.postMessage({ offersHook: "request", id, request: req }, location.origin);
  });

  const gathered = new Map(); // a shopping site's offers so far; its page may drop tiles that scroll away
  const gather = page => { for (const o of bank.parseDom(page)) gathered.set(`${o.card_name}|${o.merchant}|${o.reward_text}`, o); };
  function collect() {
    const offers = bank.parse(captures);
    if (!cfg.capture) { gather(document); offers.push(...gathered.values()); }
    else if (bank.parseDom) offers.push(...bank.parseDom(document, offers.length > 0));
    // The page's own address can contain session tokens, so the configured address is stored instead.
    return offers.map(o => ({ ...o, source_url: cfg.offersUrl }));
  }

  function passive() {
    if (scanning) return;
    const message = { type: "offers", bank: bankKey, offers: [] };
    try { message.offers = collect(); } catch (e) { message.error = `Parser failed: ${e.message}`; }
    if (message.offers.length || message.error) chrome.runtime.sendMessage(message).catch(() => {});
  }

  async function readEverything() {
    for (let round = 0; round < 60 && !late(); round++) {
      const next = bank.followUps(captures);
      if (!next.length) return;
      const before = captures.length;
      for (const req of next) { if (late()) return; await request(req); await sleep(OFFERS_CONFIG.requestGapMs); }
      if (captures.length === before) return; // no answers at all: keep what we have
    }
  }

  async function eachCardInMenu({ open, option }) {
    const options = () => document.querySelectorAll(option);
    const show = async () => { if (!options().length) { document.querySelector(open)?.click(); await sleep(800); } };
    const label = (from, node) => { for (const c of captures.slice(from)) c.cardLabel ??= node?.textContent ?? ""; };
    label(0, document.querySelector(open)); // what is already loaded is for the card shown
    await show();
    for (let i = 0, count = options().length; i < count && !late(); i++) {
      await show();
      const before = captures.length;
      const choice = options()[i];
      choice?.click();
      for (let t = 0; t < 10 && captures.length === before; t++) await sleep(500);
      await sleep(OFFERS_CONFIG.requestGapMs);
      label(before, choice);
    }
  }

  const tiles = () => cfg.dom?.tile ? document.querySelectorAll(cfg.dom.tile).length : 0;

  /** Scroll down a screen at a time, as a person would; at the bottom, wait for more until nothing new comes. */
  async function scrollForMore() {
    const count = () => { if (!cfg.capture) gather(document); return captures.length + tiles() + gathered.size; };
    const atBottom = () => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 5;
    for (let idle = 0, before = count(); idle < (cfg.scrollIdle ?? 4) && bank.more(captures);) {
      if (late()) { reachedEnd = false; return; }
      if (!atBottom()) { window.scrollBy(0, window.innerHeight * 0.8); await sleep(400); count(); if (!atBottom()) continue; }
      window.dispatchEvent(new Event("scroll")); // a page already at its end hears no other scroll
      await sleep(cfg.scrollWaitMs ?? 900);
      const now = count();
      idle = now === before ? idle + 1 : 0;
      before = now;
    }
  }

  async function pressSeeMore(label) {
    for (let i = 0; i < 30 && !late(); i++) {
      const before = tiles(), button = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === label);
      if (!button) return;
      button.click();
      for (let t = 0; t < 10 && tiles() === before; t++) await sleep(500);
      if (tiles() === before) return;
    }
  }

  async function readPage(url) {
    await sleep(OFFERS_CONFIG.requestGapMs);
    const reply = await fetch(url, { credentials: "same-origin" });
    if (!reply.ok) throw new Error(`${new URL(url).pathname} answered ${reply.status}`);
    const page = new DOMParser().parseFromString(await reply.text(), "text/html");
    if (!bank.parseDom(page).length) throw new Error(`No offers found on ${new URL(url).pathname}`);
    gather(page);
  }

  const entryLink = () => document.querySelector(`iframe[src^="${cfg.entry.linkPrefix}"]`)
    ?? [...document.querySelectorAll("a[href]")].find(a => a.href.startsWith(cfg.entry.linkPrefix));

  const visible = node => Boolean(node?.getClientRects().length);
  const shown = mark => mark === true || (mark instanceof Element && visible(mark)); // a site's own "Sign in" button
  const signedOut = () => /log-?(in|on|off|out)\b|sign-?in/i.test(location.pathname + location.hash) || visible(document.querySelector("input[type='password']"))
    || shown(bank.signedOut?.(document));
  const refused = () => captures.some(c => c.status === 401 || c.status === 403) && !captures.some(c => c.status === 200);

  /** Wait for the page's first data. Signed out = a sign-in page that stays for 2 seconds. */
  async function ready() {
    for (let t = 0, out = 0; t < OFFERS_CONFIG.firstDataMs; t += 500) {
      out = signedOut() ? out + 1 : 0;
      if (out >= 4 || (refused() && t >= 5000)) throw new Error("Signed out");
      if (!out && (captures.some(c => c.status === 200) || (!cfg.capture && tiles()))) return;
      await sleep(500);
    }
    if (signedOut()) throw new Error("Signed out");
  }

  /** What the page answered, for fixing a parser: kinds and status codes only. */
  const seen = () => !cfg.capture ? `${tiles()} offer tiles on the page` : Object.keys(cfg.capture).map(kind =>
    `${kind}: ${[...new Set(captures.filter(c => c.kind === kind).map(c => c.json ? c.status : `${c.status} not JSON`))].join("/") || "none"}`).join(", ");

  /** Field names and types of an answer, never its values. Names with digits (ids) are masked. */
  const shape = (v, depth = 0) => Array.isArray(v) ? `[${v.length ? shape(v[0], depth + 1) : ""}]`
    : v && typeof v === "object" ? depth > 3 ? "{}" : `{${Object.keys(v).slice(0, 30).map(k => `${/\d{3}/.test(k) ? "#" : k}:${shape(v[k], depth + 1)}`).join(",")}}`
    : v === null ? "null" : typeof v;

  /** For the service's log, when a page is not laid out as expected. */
  function note(offers) {
    if (bank.describe) return bank.describe(document);
    const accounts = captures.find(c => c.kind === "accounts");
    if (!cfg.capture?.accounts || offers.every(o => o.card_last4)) return undefined;
    return `${seen()}; accounts ${accounts ? shape(accounts.json) : "not seen"}`;
  }

  async function scan(check) {
    if (document.readyState === "loading") await new Promise(r => addEventListener("DOMContentLoaded", r, { once: true }));
    if (cfg.entry?.host === location.hostname) {
      for (let t = 0; t < 20 && !entryLink(); t++) {
        if (t >= 2 && signedOut()) throw new Error("Signed out");
        await sleep(1000);
      }
      const link = entryLink();
      if (!link) throw new Error("The link to the offers page was not found");
      if (check) return [];
      if (link.href) location.assign(link.href); // else it is a frame on this page, scanned by itself
      return null; // the offers page finishes the scan
    }
    await ready();
    if (check) return [];
    await sleep(OFFERS_CONFIG.settleMs);
    await readEverything();
    if (cfg.cardMenu && (bank.wantsCardMenu?.(captures) ?? true)) await eachCardInMenu(cfg.cardMenu);
    if (cfg.scroll) await scrollForMore();
    if (cfg.dom?.seeMore) await pressSeeMore(cfg.dom.seeMore);
    for (const url of cfg.pages ?? []) await readPage(url);

    let offers = collect();
    if (!offers.length) offers = !cfg.capture ? [] : offersLib.offersFromText(document).map(o => ({ ...o, card_name: cfg.name, source_url: cfg.offersUrl }));
    if (offers.length) return offers;
    if (cfg.capture && !captures.length) throw new Error("Signed out, or the page did not open"); // not even the page's own data
    throw new Error(signedOut() || refused() ? "Signed out" : `No offers found (${seen()})`);
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => { if (message === "alive?") reply(true); });
  chrome.runtime.sendMessage({ type: "hello", bank: bankKey }).then(async reply => {
    if (!reply?.scan) return;
    scanning = true;
    deadline = Date.now() + ((cfg.timeoutMin ?? OFFERS_CONFIG.scanTimeoutMin) - 1) * 60000;
    const message = { type: "done", bank: bankKey, offers: [] };
    try {
      const offers = await scan(reply.check);
      if (!offers) return;
      message.offers = offers;
      message.complete = reachedEnd && !late() && !(cfg.foreground && document.hidden);
      message.note = reply.check ? undefined : note(offers);
    } catch (e) {
      // A sign-in form can sit in a frame of the bank's page (Chase).
      if (window !== top && !cfg.entry && !visible(document.querySelector("input[type='password']"))) return; // a helper frame without offers; the page itself reports
      message.error = e.message;
    }
    await chrome.runtime.sendMessage(message);
  }).catch(() => {});
})();
