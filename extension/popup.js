"use strict";
const $ = id => document.getElementById(id);
const DEFAULTS = { port: 8477, secret: "", enabled: {}, schedule: false, everyHours: 12 };
let current = DEFAULTS;

async function save(change) {
  current = { ...current, ...change };
  await chrome.storage.local.set({ settings: current });
  await chrome.runtime.sendMessage({ type: "settings" });
  $("dashboard").href = `http://127.0.0.1:${current.port}/`;
}

function checkbox(label, checked, onchange) {
  const box = Object.assign(document.createElement("input"), { type: "checkbox", checked });
  box.setAttribute("aria-label", label);
  box.onchange = () => onchange(box.checked);
  return box;
}

async function showBanks() {
  const { results = {} } = await chrome.storage.local.get("results");
  $("banks").replaceChildren(...Object.entries(OFFERS_CONFIG.banks).map(([key, bank]) => {
    const row = document.createElement("tr");
    const cells = [0, 1, 2].map(() => row.insertCell());
    cells[0].append(checkbox(`Scan ${bank.name}`, current.enabled[key] !== false, on => save({ enabled: { ...current.enabled, [key]: on } })));
    cells[1].textContent = bank.name;
    cells[2].textContent = results[key]?.text ?? "Not scanned yet";
    if (results[key]) cells[2].append(Object.assign(document.createElement("small"), { textContent: new Date(results[key].at).toLocaleString() }));
    return row;
  }));
}

$("scan").onclick = async () => {
  const started = await chrome.runtime.sendMessage({ type: "scan" });
  $("message").textContent = started === true ? "Scanning. You can close this." : "A scan is already running.";
};
$("test").onclick = async () => {
  try {
    const r = await fetch(`http://127.0.0.1:${current.port}/ping`, { headers: { "X-Offers-Secret": current.secret } });
    $("message").textContent = r.ok ? "Connected." : r.status === 401 ? "The service is running, but the secret is wrong." : `The service answered ${r.status}.`;
  } catch { $("message").textContent = "No answer. Is the service running?"; }
};
for (const id of ["port", "everyHours"]) $(id).onchange = () => $(id).checkValidity() && save({ [id]: Number($(id).value) });
$("secret").onchange = () => save({ secret: $("secret").value.trim() });
$("schedule").onchange = () => save({ schedule: $("schedule").checked });
chrome.storage.onChanged.addListener(changes => { if (changes.results) showBanks(); });

(async () => {
  current = { ...DEFAULTS, ...(await chrome.storage.local.get("settings")).settings };
  for (const id of ["port", "everyHours", "secret"]) $(id).value = current[id];
  $("schedule").checked = current.schedule;
  $("dashboard").href = `http://127.0.0.1:${current.port}/`;
  showBanks();
})();
