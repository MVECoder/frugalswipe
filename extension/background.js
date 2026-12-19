/* Service worker: opens one bank at a time in a tab, collects what the content script found and
   posts it to the local service. Scan state lives in storage because Chrome may stop this worker. */
importScripts("config.js");

const DEFAULTS = { port: 8477, secret: "", enabled: {}, schedule: false, everyHours: 12 };
const settings = async () => ({ ...DEFAULTS, ...(await chrome.storage.local.get("settings")).settings });
const state = async () => (await chrome.storage.session.get("scan")).scan ?? { queue: [], current: null, manual: false };
const setState = scan => chrome.storage.session.set({ scan });

// One thing at a time, so two events cannot overwrite each other's state.
let chain = Promise.resolve();
const serial = job => (chain = chain.then(job, job));

async function note(bank, text) {
  const { results = {} } = await chrome.storage.local.get("results");
  await chrome.storage.local.set({ results: { ...results, [bank]: { text, at: Date.now() } } });
}

async function send(batch) {
  const { port, secret } = await settings();
  const r = await fetch(`http://127.0.0.1:${port}/offers`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Offers-Secret": secret }, body: JSON.stringify(batch) });
  if (!r.ok) throw new Error(r.status === 401 ? "the service refused the secret" : `the service answered ${r.status}`);
  return r.json();
}

/** Deliver a result; if the service is down, keep the newest one per bank and retry later. */
async function deliver(source, offers, error) {
  const batch = { source, offers, error: error ?? null };
  const { pending = {} } = await chrome.storage.local.get("pending");
  try {
    await send(batch);
    delete pending[source];
    await note(source, error ? `Failed: ${error}` : `${offers.length} offers`);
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

async function startScan(banks, manual) {
  const s = await state();
  if (s.current) return false;
  const { enabled } = await settings();
  const queue = banks ?? Object.keys(OFFERS_CONFIG.banks).filter(b => enabled[b] !== false);
  await retryPending();
  await setState({ queue, current: null, manual });
  await next();
  return true;
}

async function next() {
  const s = await state();
  const bank = s.queue.shift();
  if (!bank) return setState({ queue: [], current: null, manual: false });
  const cfg = OFFERS_CONFIG.banks[bank];
  await note(bank, "Scanning...");
  // about:blank first: the tab must be known as a scan tab before the bank page says hello.
  const tab = await chrome.tabs.create({ url: "about:blank", active: Boolean(s.manual && cfg.foreground) });
  await setState({ ...s, current: { bank, tabs: [tab.id] } });
  chrome.alarms.create("scan-timeout", { delayInMinutes: OFFERS_CONFIG.scanTimeoutMin });
  await chrome.tabs.update(tab.id, { url: cfg.offersUrl });
}

async function finish(bank, offers, error) {
  const s = await state();
  if (s.current?.bank !== bank) return;
  await setState({ ...s, current: null });
  await chrome.alarms.clear("scan-timeout");
  await deliver(bank, offers, error);
  for (const id of s.current.tabs) await chrome.tabs.remove(id).catch(() => {});
  await next();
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
      const { current } = await state();
      return { scan: current?.bank === message.bank && current.tabs.includes(tabId) };
    },
    async offers() { await deliver(message.bank, message.offers, message.error); },
    async done() { if ((await state()).current?.tabs.includes(tabId)) await finish(message.bank, message.offers, message.error); },
    async scan() { return fromPopup ? startScan(message.banks, true) : null; },
    async settings() { if (fromPopup) await applySchedule(); },
  };
  if (!Object.hasOwn(jobs, message.type)) return false;
  serial(jobs[message.type]).then(reply, e => reply({ error: e.message }));
  return true;
});

// A bank may open its offers in a new tab: treat that tab as part of the scan.
chrome.tabs.onCreated.addListener(tab => serial(async () => {
  const s = await state();
  if (s.current && s.current.tabs.includes(tab.openerTabId)) await setState({ ...s, current: { ...s.current, tabs: [...s.current.tabs, tab.id] } });
}));

chrome.tabs.onRemoved.addListener(id => serial(async () => {
  const { current } = await state();
  if (current?.tabs.includes(id) && current.tabs.length === 1) await finish(current.bank, [], "The scan tab was closed");
}));

chrome.alarms.onAlarm.addListener(alarm => serial(async () => {
  if (alarm.name === "scan") await startScan(null, false);
  if (alarm.name === "scan-timeout") {
    const { current } = await state();
    if (current) await finish(current.bank, [], "Timed out; probably signed out");
  }
}));

// A browser restart clears alarms in some Chrome versions and always ends a scan.
chrome.runtime.onStartup.addListener(() => serial(async () => {
  if (!(await chrome.alarms.get("scan"))) await applySchedule();
  await retryPending();
}));
chrome.runtime.onInstalled.addListener(() => serial(applySchedule));
