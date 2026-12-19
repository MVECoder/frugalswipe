/* Service worker: opens each bank in its own tab, collects what the content script found and
   posts it to the local service. Scan state lives in storage because Chrome may stop this worker. */
importScripts("config.js");

const SIGNED_OUT = "Signed out", SILENT = "Signed out, or the page did not open";
const needsSignIn = error => error === SIGNED_OUT || error === SILENT;

const DEFAULTS = { port: 8477, secret: "", enabled: {}, schedule: false, everyHours: 12 };
const settings = async () => ({ ...DEFAULTS, ...(await chrome.storage.local.get("settings")).settings });
/** Running scans: { bank: { tabs: [ids], check: only look whether the bank is signed in,
    front: needs the visible tab, waiting: until the bank in front is done } } */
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

async function send(batch) {
  const { port, secret } = await settings();
  const r = await fetch(`http://127.0.0.1:${port}/offers`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Offers-Secret": secret }, body: JSON.stringify(batch) });
  if (!r.ok) throw new Error(r.status === 401 ? "the service refused the secret" : `the service answered ${r.status}`);
  return r.json();
}

/** Deliver a result; if the service is down, keep the newest one per bank and retry later. */
async function deliver(source, offers, error, details, complete = false) {
  const batch = { source, offers, error: error ?? null, note: details ?? null, complete };
  const { pending = {} } = await chrome.storage.local.get("pending");
  try {
    await send(batch);
    delete pending[source];
    await note(source, error ?? `${offers.length} offers`, needsSignIn(error));
  } catch (e) {
    if (offers.length || !pending[source]) pending[source] = batch;
    await note(source, `Not saved yet: ${e.message}`);
  }
  await chrome.storage.local.set({ pending });
}

async function retryPending() {
  const { pending = {} } = await chrome.storage.local.get("pending");
  for (const { source, offers, error } of Object.values(pending)) await deliver(source, offers, error); // late, so not taken as complete
}

/** Have the service check Gmail, and wait for it outside the chain so the banks go on. */
async function checkMail() {
  const { port, secret } = await settings();
  const ask = async method => {
    const r = await fetch(`http://127.0.0.1:${port}/poll`, { method, headers: { "X-Offers-Secret": secret } });
    if (!r.ok) throw new Error(r.status === 401 ? "The service refused the secret" : r.status === 404 ? "Restart the service first" : `The service answered ${r.status}`);
    return r.json();
  };
  const say = text => serial(() => note("email", text));
  try {
    await say("Checking...");
    await ask("POST");
    for (let i = 0; i < 90; i++) { // up to 3 minutes
      await new Promise(r => setTimeout(r, 2000));
      const state = await ask("GET");
      if (!state.busy) return await say(state.error ?? `${state.count} offers`);
    }
    await say("Still checking in the service");
  } catch (e) { await say(e instanceof TypeError ? "The service is not running" : e.message); }
}

/** Scan (or only check) the given banks side by side; one that is already running is left alone.
    Banks whose pages load offers only while visible take turns, as one tab can be in front. */
async function start(banks, { manual = false, check = false } = {}) {
  const { enabled } = await settings();
  await retryPending();
  if (!check && (banks ? banks.includes("email") : enabled.email !== false)) checkMail();
  for (const bank of banks ?? Object.keys(OFFERS_CONFIG.banks).filter(b => enabled[b] !== false)) {
    const scans = await running(), cfg = OFFERS_CONFIG.banks[bank];
    if (!cfg || scans[bank]) continue;
    const front = Boolean(manual && !check && cfg.foreground), waiting = front && Object.values(scans).some(s => s.front);
    await setRunning({ ...scans, [bank]: { tabs: [], check, front, waiting } });
    if (waiting) await note(bank, "Waiting for its turn...");
    else await open(bank);
  }
}

async function open(bank) {
  const scans = await running(), { check, front } = scans[bank], cfg = OFFERS_CONFIG.banks[bank];
  await note(bank, check ? "Checking sign-in..." : "Scanning...");
  // about:blank first: the tab must be known as a scan tab before the bank page says hello.
  const tab = await chrome.tabs.create({ url: "about:blank", active: front });
  await setRunning({ ...scans, [bank]: { tabs: [tab.id], check, front } });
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

/** End a bank's scan and close its tabs. */
async function end(bank) {
  const { [bank]: scan, ...rest } = await running();
  if (!scan) return null;
  await setRunning(rest);
  await chrome.alarms.clear(`timeout ${bank}`);
  await chrome.alarms.clear(`alive ${bank}`);
  for (const id of scan.tabs) await chrome.tabs.remove(id).catch(() => {});
  const next = Object.keys(rest).find(b => rest[b].waiting);
  if (scan.front && !scan.waiting && next) await open(next);
  return scan;
}

async function finish(bank, offers, error, details, complete) {
  const scan = await end(bank);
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
  const tabId = sender.tab?.id, fromPopup = sender.url?.startsWith(chrome.runtime.getURL(""));
  const jobs = {
    async hello() {
      const scan = (await running())[message.bank];
      if (!scan?.tabs.includes(tabId)) return { scan: false };
      return { scan: true, check: scan.check };
    },
    async offers() { await deliver(message.bank, message.offers, message.error); },
    async done() { if (bankOfTab(await running(), tabId) === message.bank) await finish(message.bank, message.offers, message.error, message.note, message.complete); },
    async signedOut() { const bank = bankOfTab(await running(), tabId); if (bank) await finish(bank, [], SIGNED_OUT); },
    async scan() { if (fromPopup) await start(message.banks, { manual: true, check: message.check }); },
    async stop() { if (fromPopup && await end(message.bank)) await note(message.bank, "Stopped"); },
    async settings() { if (fromPopup) await applySchedule(); },
  };
  if (!Object.hasOwn(jobs, message.type)) return false;
  serial(jobs[message.type]).then(reply, e => reply({ error: e.message }));
  return true;
});

// A bank may open its offers in a new tab: treat that tab as part of the scan.
chrome.tabs.onCreated.addListener(tab => serial(async () => {
  const scans = await running(), bank = bankOfTab(scans, tab.openerTabId);
  if (bank) await setRunning({ ...scans, [bank]: { ...scans[bank], tabs: [...scans[bank].tabs, tab.id] } });
}));

chrome.tabs.onRemoved.addListener(id => serial(async () => {
  const scans = await running(), bank = bankOfTab(scans, id);
  if (!bank) return;
  const tabs = scans[bank].tabs.filter(t => t !== id);
  await setRunning({ ...scans, [bank]: { ...scans[bank], tabs } });
  if (!tabs.length && await end(bank)) await note(bank, "Stopped: its tab was closed");
}));

chrome.alarms.onAlarm.addListener(alarm => serial(async () => {
  const [kind, bank] = alarm.name.split(" ");
  if (kind === "scan") await start();
  if (kind === "timeout") await finish(bank, [], "Timed out");
  if (kind === "alive" && !(await onBankPage(bank))) await finish(bank, [], SILENT);
}));

// A browser restart clears alarms in some Chrome versions and always ends a scan.
chrome.runtime.onStartup.addListener(() => serial(async () => {
  if (!(await chrome.alarms.get("scan"))) await applySchedule();
  await retryPending();
}));
chrome.runtime.onInstalled.addListener(() => serial(applySchedule));
