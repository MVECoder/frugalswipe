"use strict";
const NAMES = { ...Object.fromEntries(Object.entries(OFFERS_CONFIG.banks).map(([key, bank]) => [key, bank.name])), email: "Gmail" };
const STATUS = { available: "Not added", added: "Added", used: "Used", expired: "Expired" };
const PORTALS = ["Capital One Shopping", "Rakuten online"]; // earned by shopping through the site, not linked to a card
const isPortal = o => PORTALS.includes(o.card_name);
const offersPage = source => source === "email" ? "https://mail.google.com/" : OFFERS_CONFIG.banks[source].offersUrl;
const $ = id => document.getElementById(id);
let labeling = false, offers = [], sort = { key: "expires_on", dir: 1 };

function el(tag, props = {}, ...children) { // textContent only: offer text is never parsed as HTML
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const money = v => v == null ? "" : "$" + v.toLocaleString("en-US", { minimumFractionDigits: v % 1 ? 2 : 0 });
const localDay = iso => new Date(iso + "T00:00:00");
const daysLeft = iso => Math.round((localDay(iso) - new Date(new Date().toDateString())) / 864e5);
const shortDate = iso => localDay(iso.slice(0, 10)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const when = iso => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const cardLabel = o => [o.card_name || NAMES[o.source], o.card_last4 && "…" + o.card_last4].filter(Boolean).join(" ");

function reward(o) {
  if (o.reward_value == null) return o.reward_text || "";
  const upTo = /^(earn |get )?up to/i.test(o.reward_text || "") ? "Up to " : "";
  if (o.reward_type === "percent") return `${upTo}${o.reward_value}%`;
  if (o.reward_type === "fixed") return upTo + money(o.reward_value);
  return o.reward_value < 100 ? `${upTo}${o.reward_value}X points` : `${upTo}${o.reward_value.toLocaleString("en-US")} points`;
}

const send = message => chrome.runtime.sendMessage(message);

async function load() {
  const { data = offersStore.empty(), settings, update = {}, log = [] } = await chrome.storage.local.get(["data", "settings", "update", "log"]);
  offers = offersStore.list(data);
  const { enabled, secret } = { ...OFFERS_CONFIG.settings, ...settings };
  // A source that is switched off or not set up is shown only while it still has offers.
  showSources(Object.keys(NAMES).map(source => offersStore.status(data, source, OFFERS_CONFIG.staleAfterHours))
    .filter(s => s.count || (enabled[s.source] !== false && !OFFERS_CONFIG.banks[s.source]?.manual && (s.source !== "email" || secret))));
  showMail(data);
  showVersion(update.latest);
  $("log-lines").textContent = log.toReversed().join("\n");
  fillCards();
  render();
}

/** Today: the time. Earlier: the date. */
const brief = iso => new Date(iso).toLocaleString("en-US", new Date(iso).toDateString() === new Date().toDateString()
  ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });

function showVersion(latest) {
  const mine = chrome.runtime.getManifest().version, newer = latest && newerVersion(latest, mine);
  $("version").textContent = `Version ${mine}`;
  $("update").hidden = !newer;
  if (newer) $("update").replaceChildren(`Version ${latest} is available. `, el("a", { href: OFFERS_CONFIG.releases.page + latest, target: "_blank", rel: "noopener noreferrer", textContent: "What is new and how to install it" }));
}

function showSources(sources) {
  $("sources").replaceChildren(...sources.map(s => {
    const name = NAMES[s.source], out = /^signed out/i.test(s.last_error || "");
    const problem = s.last_error ? (out ? "Signed out" : s.source === "email" ? "Last check failed" : "Last scan failed") : s.stale ? "Out of date" : "";
    const notes = [problem, s.last_ok ? `${problem ? "From" : "Updated"} ${brief(s.last_ok)}` : problem ? "" : "Not scanned yet"].filter(Boolean);
    const count = el("button", { type: "button", className: "count", textContent: s.count.toLocaleString("en-US"), title: `Show only ${name}` });
    count.setAttribute("aria-label", `${s.count} offers, show only ${name}`);
    count.setAttribute("aria-pressed", $("source").value === s.source);
    count.dataset.source = s.source;
    count.onclick = () => { $("source").value = $("source").value === s.source ? "" : s.source; render(); };
    return el("li", { className: problem ? "stale" : s.last_ok ? "" : "never", title: [s.last_error, s.last_ok && `Last good scan ${when(s.last_ok)}`].filter(Boolean).join("\n") },
      el("a", { href: offersPage(s.source), target: "_blank", rel: "noopener noreferrer", textContent: name }), count,
      ...notes.map(textContent => el("small", { textContent })));
  }));
}

function showMail(data) {
  const unread = Object.entries(data.emails).filter(([, m]) => m.outcome === "unparsed").sort(([, a], [, b]) => b.received.localeCompare(a.received));
  $("mail").hidden = !unread.length;
  $("mail-count").textContent = unread.length;
  $("mail-list").replaceChildren(...unread.map(([id, m]) => {
    const dismiss = el("button", { type: "button", textContent: "Dismiss" });
    dismiss.onclick = () => send({ type: "dismiss", id });
    return el("li", {}, el("a", { href: m.link, target: "_blank", rel: "noopener", textContent: m.subject || "(no subject)" }), " ",
      el("small", { textContent: `${m.sender}, ${when(m.received)} ` }), dismiss);
  }));
  const ended = offersMail.ended(data).length;
  if (!labeling) $("ended").hidden = !ended;
  if (ended && !labeling) $("ended").firstElementChild.textContent = `The offers in ${ended} ${ended === 1 ? "email have" : "emails have"} all ended. Label ${ended === 1 ? "it" : "them"} "FrugalSwipe-Expired" to review and delete. `;
}

function fillCards() {
  const chosen = $("card").value, labels = [...new Set(offers.map(cardLabel))].sort();
  $("card").replaceChildren(el("option", { value: "", textContent: "All cards" }), ...labels.map(l => el("option", { value: l, textContent: l })));
  $("card").value = labels.includes(chosen) ? chosen : "";
}

function visible() {
  const plain = s => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""); // "1800contacts" finds "1-800 Contacts"
  const q = plain($("search").value), source = $("source").value, card = $("card").value, status = $("status").value;
  const rows = offers.filter(o =>
    (!q || plain(o.merchant).includes(q) || plain(o.merchant_as_given).includes(q)) && (!source || o.source === source) && (!card || cardLabel(o) === card) &&
    (!status || (status === "open" ? ["available", "added"].includes(o.status) : o.status === status)) &&
    (!$("soon").checked || (o.expires_on && daysLeft(o.expires_on) >= 0 && daysLeft(o.expires_on) <= 7)));
  $("portal-count").textContent = `(${rows.filter(isPortal).length})`;
  return $("portal").checked || PORTALS.includes(card) ? rows : rows.filter(o => !isPortal(o));
}

function compare(a, b) {
  const val = o => sort.key === "card" ? cardLabel(o) : o[sort.key];
  const x = val(a), y = val(b);
  if (x == null || y == null) return (x == null) - (y == null) || a.merchant.localeCompare(b.merchant); // blanks always last
  if (sort.key === "reward_value" && a.reward_type !== b.reward_type) return String(a.reward_type).localeCompare(String(b.reward_type));
  const d = typeof x === "number" ? x - y : String(x).localeCompare(String(y), undefined, { sensitivity: "base" });
  return d * sort.dir || a.merchant.localeCompare(b.merchant);
}

function row(o) {
  const name = o.source_url
    ? el("a", { href: o.source_url, target: "_blank", rel: "noopener noreferrer", textContent: o.merchant }) : o.merchant;
  const left = o.expires_on && daysLeft(o.expires_on);
  const soon = o.expires_on && left >= 0 && left <= 7;
  const expires = el("td", {}, el("span", { className: soon ? "soon" : "", textContent: o.expires_on ? shortDate(o.expires_on) : "No date given" }));
  if (soon) expires.append(el("small", { textContent: left === 0 ? "today" : left === 1 ? "tomorrow" : `${left} days left` }));
  const action = el("td");
  if (o.status !== "expired") {
    const used = o.status === "used";
    const b = el("button", { type: "button", textContent: used ? "Undo used" : "Mark used" });
    b.setAttribute("aria-label", `${b.textContent}: ${o.merchant}`);
    b.onclick = () => { b.disabled = true; send({ type: "mark", id: o.id, status: used ? "added" : "used" }); };
    action.append(b);
  }
  return el("tr", {},
    el("td", { className: "merchant" }, name),
    el("td", {}, reward(o), ...(o.reward_text && o.reward_value != null ? [el("small", { textContent: o.reward_text })] : [])),
    el("td", { className: "num", textContent: money(o.min_spend) }),
    el("td", { className: "num", textContent: money(o.max_reward) }),
    expires,
    el("td", { textContent: cardLabel(o) }),
    el("td", { className: o.status === "added" ? "added" : "", textContent: STATUS[o.status] }),
    action);
}

function render() {
  const rows = visible().sort(compare);
  $("rows").replaceChildren(...rows.map(row));
  $("summary").textContent = `${rows.length.toLocaleString("en-US")} shown`;
  for (const b of document.querySelectorAll(".count")) b.setAttribute("aria-pressed", $("source").value === b.dataset.source);
  $("empty").hidden = rows.length > 0;
  $("empty").textContent = offers.length ? "No offers match these filters." : "No offers yet. Open the extension and press Scan all ticked.";
  for (const th of document.querySelectorAll("th[data-key]")) {
    if (th.dataset.key === sort.key) th.setAttribute("aria-sort", sort.dir > 0 ? "ascending" : "descending");
    else th.removeAttribute("aria-sort");
  }
}

for (const [value, textContent] of Object.entries(NAMES)) $("source").append(el("option", { value, textContent }));
for (const id of ["search", "source", "card", "status", "soon", "portal"]) $(id).addEventListener("input", render);
for (const th of document.querySelectorAll("th[data-key]")) th.firstElementChild.onclick = () => {
  const key = th.dataset.key, bigFirst = key === "reward_value" || key === "max_reward";
  sort = { key, dir: sort.key === key ? -sort.dir : bigFirst ? -1 : 1 };
  render();
};
const openHelp = () => { if (!$("help").open) $("help").showModal(); };
$("help-open").onclick = openHelp;
$("help-close").onclick = () => $("help").close();
$("help").onclick = e => { if (e.target === $("help")) $("help").close(); }; // a click beside it
$("help").onclose = () => { if (location.hash === "#help") history.replaceState(null, "", location.pathname); };
if (location.hash === "#help") openHelp(); // the extension's "?"
$("ended").lastElementChild.onclick = async event => {
  labeling = event.target.disabled = true;
  $("ended").firstElementChild.textContent = "Labeling...";
  const { labeled, error } = await send({ type: "label" });
  $("ended").firstElementChild.textContent = error ?? `${labeled} labeled "FrugalSwipe-Expired" in Gmail.`;
  event.target.hidden = !error;
  event.target.disabled = false;
};
$("log-copy").onclick = () => navigator.clipboard.writeText($("log-lines").textContent);
let soon;
chrome.storage.onChanged.addListener(changes => { if (changes.data || changes.settings || changes.update || changes.log) { clearTimeout(soon); soon = setTimeout(load, 200); } });
load();
send({ type: "tidy" }); // offers that ended since the last scan
