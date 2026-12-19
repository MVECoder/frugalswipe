"use strict";
const $ = id => document.getElementById(id);
let current = OFFERS_CONFIG.settings;

async function save(change) {
  current = { ...current, ...change };
  await chrome.storage.local.set({ settings: current });
  await chrome.runtime.sendMessage({ type: "settings" });
}

function checkbox(label, checked, onchange) {
  const box = Object.assign(document.createElement("input"), { type: "checkbox", checked });
  box.setAttribute("aria-label", label);
  box.onchange = () => onchange(box.checked);
  return box;
}

const send = message => chrome.runtime.sendMessage(message);

/** Today: the time. Earlier: the date. */
const when = at => new Date(at).toDateString() === new Date().toDateString()
  ? new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });

/** The manual site in the tab behind the popup, if any. Its content script answers, so no "tabs" permission is needed. */
const manualPage = (async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const bank = tab && await chrome.tabs.sendMessage(tab.id, "manual site?", { frameId: 0 }).catch(() => null);
  return bank ? { bank, tab: tab.id } : {};
})();

async function showBanks() {
  const page = await manualPage;
  const { results = {} } = await chrome.storage.local.get("results");
  const { running = {} } = await chrome.storage.session.get("running");
  $("banks").replaceChildren(...[...Object.entries(OFFERS_CONFIG.banks), ...(current.secret ? [["email", { name: "Gmail", offersUrl: "https://mail.google.com/" }]] : [])].map(([key, bank]) => {
    const row = document.createElement("tr"), last = results[key];
    const cells = [0, 1, 2, 3].map(() => row.insertCell());
    if (!bank.manual) cells[0].append(checkbox(`Include ${bank.name}`, current.enabled[key] !== false, on => save({ enabled: { ...current.enabled, [key]: on } })));
    cells[1].append(Object.assign(document.createElement("a"), { href: bank.offersUrl, target: "_blank", rel: "noopener", textContent: bank.name }));
    cells[2].textContent = last?.text ?? (bank.manual ? "Read by hand" : "Not scanned yet");
    if (last?.signedOut) cells[2].append(" ", Object.assign(document.createElement("a"), { href: bank.offersUrl, target: "_blank", textContent: "Sign in" }));
    if (last) cells[2].append(" ", Object.assign(document.createElement("small"), { textContent: when(last.at), title: new Date(last.at).toLocaleString() }));
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: running[key] ? "Stop" : key === "email" ? "Check" : "Scan" });
    button.onclick = () => send(running[key] ? { type: "stop", bank: key } : { type: "scan", banks: [key] });
    if (bank.manual) {
      const here = page.bank === key;
      button.textContent = here ? "Read page" : "Open";
      button.title = here ? "Store the offers shown on this page" : "Open the page, then come back here to read it";
      button.onclick = () => here ? chrome.tabs.sendMessage(page.tab, "read this page", { frameId: 0 }).catch(() => {}) : chrome.tabs.create({ url: bank.offersUrl });
    }
    button.setAttribute("aria-label", `${button.textContent} ${bank.name}`);
    cells[3].append(button);
    return row;
  }));
}

/** New files on this PC that Chrome has not loaded yet, or a newer release on GitHub. */
async function showUpdate() {
  const mine = chrome.runtime.getManifest().version, { update = {} } = await chrome.storage.local.get("update");
  const files = (await (await fetch(chrome.runtime.getURL("manifest.json"), { cache: "no-store" })).json()).version; // read from the folder
  const { running = {} } = await chrome.storage.session.get("running");
  let text, action;
  if (files !== mine) {
    text = `Version ${files} is installed. Chrome still uses ${mine}.`;
    action = Object.assign(document.createElement("button"), { type: "button", textContent: "Reload", disabled: Object.keys(running).length > 0 });
    action.title = action.disabled ? "Wait until the scans are done" : "";
    action.onclick = () => chrome.runtime.reload(); // Chrome reads the folder again
  } else if (update.latest && newerVersion(update.latest, mine)) {
    text = `Version ${update.latest} is available.`;
    action = Object.assign(document.createElement("a"), { href: OFFERS_CONFIG.releases.page + update.latest, target: "_blank", rel: "noopener noreferrer", textContent: "What is new" });
  }
  $("update").hidden = !text;
  if (text) $("update").replaceChildren(Object.assign(document.createElement("span"), { textContent: text }), action);
}

$("scan").onclick = () => send({ type: "scan" });
$("check").onclick = () => send({ type: "scan", check: true });
$("test").onclick = async () => {
  try {
    const r = await fetch(`http://127.0.0.1:${current.port}/ping`, { headers: { "X-Offers-Secret": current.secret } });
    $("message").textContent = r.ok ? "Connected." : r.status === 401 ? "The service is running, but the secret is wrong." : `The service answered ${r.status}.`;
  } catch { $("message").textContent = "No answer. Is the service running?"; }
};
for (const id of ["port", "everyHours"]) $(id).onchange = () => $(id).checkValidity() && save({ [id]: Number($(id).value) });
$("secret").onchange = async () => { await save({ secret: $("secret").value.trim() }); showBanks(); };
$("updates").onchange = () => save({ updates: $("updates").checked });
$("schedule").onchange = () => save({ schedule: $("schedule").checked });
chrome.storage.onChanged.addListener(changes => { if (changes.results || changes.running) showBanks();
  if (changes.running) showUpdate();
});

(async () => {
  current = { ...OFFERS_CONFIG.settings, ...(await chrome.storage.local.get("settings")).settings };
  for (const id of ["port", "everyHours", "secret"]) $(id).value = current[id];
  $("schedule").checked = current.schedule;
  $("updates").checked = current.updates;
  showBanks();
  showUpdate();
})();
