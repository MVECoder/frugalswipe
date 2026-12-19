/* Runs on the bank pages. Normal browsing: whatever offers the page loads are passed on.
   During a scan: also asks for the other cards/pages, scrolls, then reports. */
(() => {
  const bankKey = offersBankForHost(location.hostname);
  if (!bankKey) return;
  const cfg = OFFERS_CONFIG.banks[bankKey], bank = OFFERS_BANKS[bankKey];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const captures = [], waiting = new Map();
  let scanning = false, timer = null, nextId = 1, deadline = Infinity;
  const late = () => Date.now() > deadline; // stop early enough to still report what was read

  // Whichever of hook.js and this script runs first, the hook gets its settings.
  const configureHook = () => document.dispatchEvent(new CustomEvent("offers-config",
    { detail: JSON.stringify({ capture: cfg.capture, captureHeaders: cfg.captureHeaders, urls: cfg.urls }) }));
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

  function collect() {
    const offers = bank.parse(captures);
    if (bank.parseDom) offers.push(...bank.parseDom(document, offers.length > 0));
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
    await show();
    for (let i = 0, count = options().length; i < count && !late(); i++) {
      await show();
      const before = captures.length;
      options()[i]?.click();
      for (let t = 0; t < 10 && captures.length === before; t++) await sleep(500);
      await sleep(OFFERS_CONFIG.requestGapMs);
    }
  }

  async function scrollForMore() {
    for (let i = 0, idle = 0; i < 80 && idle < 4 && !late() && bank.more(captures); i++) {
      const before = captures.length;
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(900);
      idle = captures.length === before ? idle + 1 : 0;
    }
  }

  async function followEntryLink() {
    for (let t = 0; t < 20; t++) {
      if (document.querySelector(`iframe[src^="${cfg.entry.linkPrefix}"]`)) return true; // scanned in its own frame
      const link = [...document.querySelectorAll("a[href]")].find(a => a.href.startsWith(cfg.entry.linkPrefix));
      if (link) { location.assign(link.href); return true; }
      await sleep(1000);
    }
    return false;
  }

  const signedOut = () => /log-?(in|on|off|out)\b|sign-?in/i.test(location.pathname + location.hash) || Boolean(document.querySelector("input[type='password']"));

  async function scan() {
    if (document.readyState === "loading") await new Promise(r => addEventListener("DOMContentLoaded", r, { once: true }));
    if (cfg.entry?.host === location.hostname) {
      if (await followEntryLink()) return null; // the next page (or frame) finishes the scan
      throw new Error(signedOut() ? "Signed out" : "The link to the offers page was not found");
    }
    for (let t = 0; t < OFFERS_CONFIG.firstDataMs && !captures.length; t += 500) await sleep(500);
    await sleep(OFFERS_CONFIG.settleMs);
    if (signedOut()) throw new Error("Signed out");
    await readEverything();
    if (cfg.cardMenu) await eachCardInMenu(cfg.cardMenu);
    if (cfg.scroll) await scrollForMore();

    let offers = collect();
    if (!offers.length) offers = offersLib.offersFromText(document).map(o => ({ ...o, card_name: cfg.name, source_url: cfg.offersUrl }));
    if (offers.length) return offers;
    const refused = captures.some(c => c.status === 401 || c.status === 403);
    throw new Error(signedOut() || refused ? "Signed out" : "No offers found; the page may have changed");
  }

  chrome.runtime.sendMessage({ type: "hello", bank: bankKey }).then(async reply => {
    if (!reply?.scan) return;
    scanning = true;
    deadline = Date.now() + (OFFERS_CONFIG.scanTimeoutMin - 1) * 60000;
    const message = { type: "done", bank: bankKey, offers: [] };
    try {
      const offers = await scan();
      if (!offers) return;
      message.offers = offers;
    } catch (e) { message.error = e.message; }
    await chrome.runtime.sendMessage(message);
  }).catch(() => {});
})();
