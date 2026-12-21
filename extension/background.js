/* Service worker: opens each bank in its own tab and stores what the content script found.
   All state lives in storage because Chrome may stop this worker. */
importScripts("config.js", "normalize.js", "merchants.js", "store.js", "email.js");

const SIGNED_OUT = "Signed out", SILENT = "Signed out, or the page did not open";
const needsSignIn = error => error === SIGNED_OUT || error === SILENT;

const settings = async () => ({ ...OFFERS_CONFIG.settings, ...(await chrome.storage.local.get("settings")).settings });
/** Running scans: { bank: { tabs: [ids], check: only look whether the bank is signed in,
    front: needs the visible tab, waiting: until the bank in front is done, manual: started by a person } } */
const running = async () => (await chrome.storage.session.get("running")).running ?? {};
const setRunning = scans => chrome.storage.session.set({ running: scans });
const bankOfTab = (scans, id) => Object.keys(scans).find(bank => scans[bank].tabs.includes(id));

// One thing at a time, so two events cannot overwrite each other's state.
let chain = Promise.resolve();
const serial = job => (chain = chain.then(job, job));

async function note(bank, text, signedOut = false) {
  const { results = {} } = await chrome.storage.local.get("results");
  await chrome.storage.local.set({ results: { ...results, [bank]: { text, signedOut, at: Date.now() } } });
}

// --- what is stored ----------------------------------------------------------
const load = async () => (await chrome.storage.local.get("data")).data ?? offersStore.empty();
const save = data => chrome.storage.local.set({ data });

/** The last lines of what happened, for the dashboard; never offer or account data. */
let logging = Promise.resolve();
const log = line => (logging = logging.then(async () => {
  const { log = [] } = await chrome.storage.local.get("log");
  await chrome.storage.local.set({ log: [...log, `${offersText.time().replace("T", " ")} ${line}`.slice(0, 4000)].slice(-OFFERS_CONFIG.logLines) });
  if ((await settings()).secret) await service("POST", "/log", { line }).catch(() => {});
}).catch(() => {}));

/** Store what a scan found and show the result in the popup. */
async function deliver(source, offers, error, details, complete = false) {
  const data = await load(), line = offersStore.receive(data, { source, offers, error, complete }, OFFERS_CONFIG);
  await save(data);
  await note(source, data.sources[source].last_error ?? `${offers.length} ${offers.length === 1 ? "offer" : "offers"}`, needsSignIn(error));
  log(line);
  if (details) log(`${source} page: ${details}`);
}

// --- the optional service on this PC: Gmail and Google Sheets -------------------
async function service(method, path, body) {
  const { port, secret } = await settings();
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "X-Offers-Secret": secret, ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(r.status === 401 ? "The service refused the secret" : r.status === 404 ? "The service is an older version: restart it" : `The service answered ${r.status}`);
  return r.json();
}

/** Have the service fetch new mails, and wait for it outside the chain so the banks go on. */
let checkingMail = false;
async function checkMail() {
  if (checkingMail) return;
  checkingMail = true;
  const say = text => serial(() => note("email", text));
  try {
    await say("Checking...");
    await service("POST", "/mail", { known: Object.keys((await load()).emails) });
    let state = { busy: true };
    for (let i = 0; i < 150 && state.busy; i++) { // up to 5 minutes
      await new Promise(r => setTimeout(r, 2000));
      state = await service("GET", "/mail");
    }
    const error = state.busy ? "Gmail did not answer in time" : state.error;
    const { senders } = await (await fetch(chrome.runtime.getURL("senders.json"))).json();
    await serial(async () => {
      const data = await load(), counts = offersMail.receive(data, state.mails ?? [], senders, state.days);
      offersStore.markSource(data, "email", error);
      offersStore.housekeeping(data, OFFERS_CONFIG);
      await save(data);
      await note("email", error ?? `${offersStore.status(data, "email", OFFERS_CONFIG.staleAfterHours).count} offers`);
      log(`email: ${JSON.stringify(counts)}${error ? `; error: ${error}` : ""}`);
    });
  } catch (e) { await say(e instanceof TypeError ? "The service is not running" : e.message); }
  finally { checkingMail = false; }
}

/** Put the Gmail label on mails whose offers have all ended. */
async function labelMails() {
  const ids = offersMail.ended(await load());
  for (let i = 0; i < ids.length; i += 25) {
    const { labeled } = await service("POST", "/mail/label", { ids: ids.slice(i, i + 25) });
    await serial(async () => {
      const data = await load();
      for (const id of labeled) if (data.emails[id]) data.emails[id].labeled = true;
      await save(data);
    });
  }
  return { labeled: ids.length };
}

async function copyToSheet() {
  if (!(await service("GET", "/ping")).sheet) return;
  const { rows } = await service("POST", "/sheet", { offers: offersStore.list(await load()).filter(o => o.status !== "expired") });
  log(`sheet updated: ${rows} offers`);
}

// --- once an hour ------------------------------------------------------------
async function hourly() {
  await serial(async () => { const data = await load(); offersStore.housekeeping(data, OFFERS_CONFIG); await save(data); });
  await checkForUpdate().catch(() => {}); // no connection: again in an hour
  const { secret, enabled } = await settings();
  if (!secret) return;
  if (enabled.email !== false) await checkMail();
  await copyToSheet().catch(e => log(`sheet: ${e.message}`));
}

/** Once a day, unless switched off: is there a newer release? A plain request for the public release list. */
async function checkForUpdate() {
  const { update = {} } = await chrome.storage.local.get("update");
  if (chrome.runtime.getManifest().update_url || !(await settings()).updates || Date.now() - (update.at ?? 0) < 864e5) return; // a store keeps its own copies up to date
  const r = await fetch(OFFERS_CONFIG.releases.api, { headers: { Accept: "application/vnd.github+json" } });
  if (r.ok) await chrome.storage.local.set({ update: { at: Date.now(), latest: newestRelease(await r.json()) } });
}

/** Scan (or only check) the given banks side by side; one that is already running is left alone.
    Banks whose pages load offers only while visible take turns, as one tab can be in front. */
async function start(banks, { manual = false, check = false } = {}) {
  const { enabled, secret } = await settings();
  if (!check && secret && (banks ? banks.includes("email") : enabled.email !== false)) checkMail();
  for (const bank of banks ?? Object.keys(OFFERS_CONFIG.banks).filter(b => enabled[b] !== false)) {
    const scans = await running(), cfg = OFFERS_CONFIG.banks[bank];
    if (!cfg || cfg.manual || scans[bank]) continue;
    const front = Boolean(manual && !check && cfg.foreground), waiting = front && Object.values(scans).some(s => s.front);
    await setRunning({ ...scans, [bank]: { tabs: [], check, front, waiting, manual } });
    if (waiting) await note(bank, "Waiting for its turn...");
    else await open(bank);
  }
}

async function open(bank) {
  const scans = await running(), { check, front, manual } = scans[bank], cfg = OFFERS_CONFIG.banks[bank];
  await note(bank, check ? "Checking sign-in..." : "Scanning...");
  // about:blank first: the tab must be known as a scan tab before the bank page says hello.
  const tab = await chrome.tabs.create({ url: "about:blank", active: front });
  await setRunning({ ...scans, [bank]: { tabs: [tab.id], check, front, manual } });
  chrome.alarms.create(`timeout ${bank}`, { delayInMinutes: cfg.timeoutMin ?? OFFERS_CONFIG.scanTimeoutMin });
  chrome.alarms.create(`alive ${bank}`, { periodInMinutes: OFFERS_CONFIG.aliveMin });
  await chrome.tabs.update(tab.id, { url: cfg.offersUrl });
  // Now and then a new tab never loads its page. Ask for it once more before the bank counts as signed out.
  setTimeout(() => serial(async () => {
    if (!(await running())[bank]?.tabs.includes(tab.id)) return;
    const alive = await chrome.tabs.sendMessage(tab.id, "alive?").catch(() => false);
    if (!alive) await chrome.tabs.update(tab.id, { url: cfg.offersUrl }).catch(() => {});
  }), 10000);
}

/** Does the content script still answer in one of the scan's tabs? If not, the bank sent the tab
    somewhere else: its sign-in page. Asked twice, because a page may just be loading. */
async function onBankPage(bank) {
  for (let i = 0; i < 2; i++) {
    for (const id of (await running())[bank]?.tabs ?? [])
      if (await chrome.tabs.sendMessage(id, "alive?").catch(() => false)) return true;
    await new Promise(r => setTimeout(r, 3000));
  }
  return false;
}

/** End a bank's scan and close its tabs, unless they are left for the person to use. */
async function end(bank, keepTabs = false) {
  const { [bank]: scan, ...rest } = await running();
  if (!scan) return null;
  await setRunning(rest);
  await chrome.alarms.clear(`timeout ${bank}`);
  await chrome.alarms.clear(`alive ${bank}`);
  if (!keepTabs) for (const id of scan.tabs) await chrome.tabs.remove(id).catch(() => {});
  const next = Object.keys(rest).find(b => rest[b].waiting);
  if (scan.front && !scan.waiting && next) await open(next);
  return scan;
}

async function finish(bank, offers, error, details, complete) {
  // Signed out during a scan someone started: leave the tab, so they can sign in there.
  const scan = await end(bank, Boolean((await running())[bank]?.manual && needsSignIn(error)));
  if (!scan) return;
  if (!scan.check) await deliver(bank, offers, error, details, complete);
  else await note(bank, error ?? "Signed in", needsSignIn(error));
}

async function applySchedule() {
  const { schedule, everyHours } = await settings();
  await chrome.alarms.clear("scan");
  if (schedule) chrome.alarms.create("scan", { periodInMinutes: Math.max(1, everyHours) * 60 });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const tabId = sender.tab?.id, fromOwnPage = sender.url?.startsWith(chrome.runtime.getURL(""));
  const jobs = {
    async hello() {
      const scans = await running(), scan = scans[message.bank];
      if (!scan) return { scan: false };
      if (!scan.tabs.includes(tabId)) {
        // A bank may open its offers in a new tab. Only a tab opened from the scan's tab that reached the bank
        // counts: a tab the person opens meanwhile must never be taken over or closed.
        if (!scan.tabs.includes(sender.tab?.openerTabId)) return { scan: false };
        await setRunning({ ...scans, [message.bank]: { ...scan, tabs: [...scan.tabs, tabId] } });
      }
      return { scan: true, check: scan.check };
    },
    async offers() { await deliver(message.bank, message.offers, message.error); },
    async done() { if (bankOfTab(await running(), tabId) === message.bank) await finish(message.bank, message.offers, message.error, message.note, message.complete); },
    async signedOut() { const bank = bankOfTab(await running(), tabId); if (bank) await finish(bank, [], SIGNED_OUT); },
    async scan() { if (fromOwnPage) await start(message.banks, { manual: true, check: message.check }); },
    async stop() { if (fromOwnPage && await end(message.bank)) await note(message.bank, "Stopped"); },
    async settings() { if (fromOwnPage) await applySchedule(); },
    // From the dashboard:
    async tidy() { const data = await load(); offersStore.housekeeping(data, OFFERS_CONFIG); await save(data); },
    async mark() {
      const data = await load(), offer = data.offers.find(o => o.id === message.id);
      if (fromOwnPage && offer && ["available", "added", "used"].includes(message.status)) { offer.status = message.status; await save(data); }
    },
    async dismiss() { const data = await load(); if (fromOwnPage && data.emails[message.id]) { data.emails[message.id].outcome = "dismissed"; await save(data); } },
  };
  if (message.type === "label" && fromOwnPage) { labelMails().then(reply, e => reply({ error: e.message })); return true; }
  if (!Object.hasOwn(jobs, message.type)) return false;
  serial(jobs[message.type]).then(reply, e => reply({ error: e.message }));
  return true;
});

chrome.tabs.onRemoved.addListener(id => serial(async () => {
  const scans = await running(), bank = bankOfTab(scans, id);
  if (!bank) return;
  const tabs = scans[bank].tabs.filter(t => t !== id);
  await setRunning({ ...scans, [bank]: { ...scans[bank], tabs } });
  if (!tabs.length && await end(bank)) await note(bank, "Stopped: its tab was closed");
}));

chrome.alarms.onAlarm.addListener(alarm => alarm.name === "hourly" ? hourly() : serial(async () => {
  const [kind, bank] = alarm.name.split(" ");
  if (kind === "scan") await start();
  if (kind === "timeout") await finish(bank, [], "Timed out");
  if (kind === "alive" && !(await onBankPage(bank))) await finish(bank, [], SILENT);
}));

// A browser restart clears alarms in some Chrome versions and always ends a scan.
chrome.runtime.onStartup.addListener(() => serial(async () => {
  if (!(await chrome.alarms.get("scan"))) await applySchedule();
  await startHourly();
}));
const startHourly = async () => { if (!(await chrome.alarms.get("hourly"))) await chrome.alarms.create("hourly", { delayInMinutes: 1, periodInMinutes: 60 }); };
chrome.runtime.onInstalled.addListener(({ previousVersion }) => serial(async () => {
  if (previousVersion && newerVersion("0.6.2", previousVersion)) { // Capital One offers were stored under names made from web addresses; a scan brings them back
    const data = await load();
    data.offers = data.offers.filter(o => o.source !== "capitalone" || o.status === "used");
    await save(data);
  }
  await applySchedule();
  await startHourly();
  await chrome.storage.local.remove("pending"); // before 0.6.0: offers that waited for the service
}));
