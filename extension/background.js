/* Service worker: opens each bank in its own tab, collects what the content script found and
   posts it to the local service. Scan state lives in storage because Chrome may stop this worker. */
importScripts("config.js");

const SIGNED_OUT = "Signed out";

const DEFAULTS = { port: 8477, secret: "", enabled: {}, schedule: false, everyHours: 12 };
const settings = async () => ({ ...DEFAULTS, ...(await chrome.storage.local.get("settings")).settings });
/** Running scans: { bank: { tabs: [ids], check: only look whether the bank is signed in } } */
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
async function deliver(source, offers, error, details) {
  const batch = { source, offers, error: error ?? null, note: details ?? null };
  const { pending = {} } = await chrome.storage.local.get("pending");
  try {
    await send(batch);
    delete pending[source];
    await note(source, error ?? `${offers.length} offers`, error === SIGNED_OUT);
  } catch (e) {
    if (offers.length || !pending[source]) pending[source] = batch;
    await note(source, `Not saved yet: ${e.message}`);
  }
  await chrome.storage.local.set({ pending });
}

async function retryPending() {
  const { pending = {} } = await chrome.storage.local.get("pending");
  for (const { source, offers, error } of Object.values(pending)) await deliver(source, offers, error);
}

/** Scan (or only check) the given banks side by side; one that is already running is left alone. */
async function start(banks, { manual = false, check = false } = {}) {
  const { enabled } = await settings();
  await retryPending();
  for (const bank of banks ?? Object.keys(OFFERS_CONFIG.banks).filter(b => enabled[b] !== false)) {
    const scans = await running(), cfg = OFFERS_CONFIG.banks[bank];
    if (!cfg || scans[bank]) continue;
    await note(bank, check ? "Checking sign-in..." : "Scanning...");
    // about:blank first: the tab must be known as a scan tab before the bank page says hello.
    const tab = await chrome.tabs.create({ url: "about:blank", active: Boolean(manual && !check && cfg.foreground) });
    await setRunning({ ...scans, [bank]: { tabs: [tab.id], check } });
    chrome.alarms.create(`timeout ${bank}`, { delayInMinutes: OFFERS_CONFIG.scanTimeoutMin });
    chrome.alarms.create(`alive ${bank}`, { periodInMinutes: OFFERS_CONFIG.aliveMin });
    await chrome.tabs.update(tab.id, { url: cfg.offersUrl });
  }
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
  return scan;
}

async function finish(bank, offers, error, details) {
  const scan = await end(bank);
  if (!scan) return;
  if (!scan.check) await deliver(bank, offers, error, details);
  else await note(bank, error ?? "Signed in", error === SIGNED_OUT);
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
    async done() { if (bankOfTab(await running(), tabId) === message.bank) await finish(message.bank, message.offers, message.error, message.note); },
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
  if (kind === "alive" && !(await onBankPage(bank))) await finish(bank, [], SIGNED_OUT);
}));

// A browser restart clears alarms in some Chrome versions and always ends a scan.
chrome.runtime.onStartup.addListener(() => serial(async () => {
  if (!(await chrome.alarms.get("scan"))) await applySchedule();
  await retryPending();
}));
chrome.runtime.onInstalled.addListener(() => serial(applySchedule));
