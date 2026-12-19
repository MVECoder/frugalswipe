const test = require("node:test"), assert = require("node:assert"), fs = require("node:fs"), path = require("node:path");
const { ext, load, plain } = require("./load.js");
const { offersText: text, offersStore: store, offersMerchants: merchants, newestRelease, newerVersion, OFFERS_CONFIG } = load("config.js", "normalize.js", "merchants.js", "store.js");

const REF = "2026-12-19", TODAY = text.day(), inDays = n => text.addDays(TODAY, n);
const offer = (more = {}) => ({ merchant: "Sample Shop", reward_text: "10% back", card_name: "Card", card_last4: "0000", expires_on: inDays(10), ...more });
const limits = { noExpiryDays: 30, purgeAfterDays: 30 };
const open = state => plain(store.list(state)).filter(o => o.status !== "expired");

test("rewards", () => {
  for (const [wording, reward_type, reward_value, min_spend, max_reward] of [
    ["10% cash back, up to $5", "percent", 10, null, 5],
    ["Up to $45 back", "fixed", 45, null, null],
    ["Spend $100 or more, earn $20 back", "fixed", 20, 100, null],
    ["Spend $1,000 or more, earn $200 back, up to 3 times", "fixed", 200, 1000, null],
    ["Earn 5X points per dollar", "points", 5, null, null],
    ["Spend $50, earn 2,000 Membership Rewards\u00ae points", "points", 2000, 50, null],
    ["Earn 4\u20245% back", "percent", 4.5, null, null],
    ["$8 cash back on $40 or more", "fixed", 8, 40, null],
    ["Something nice", null, null, null, null],
  ]) assert.deepEqual(plain(text.parseReward(wording)), { reward_type, reward_value, min_spend, max_reward }, wording);
});

test("hostile wording is not slow", () => {
  const start = Date.now();
  text.parseReward("9 bonus" + " bonus".repeat(2000) + " x");
  assert.ok(Date.now() - start < 1000);
});

test("dates", () => {
  for (const [wording, expected] of [
    ["2027-01-31", "2027-01-31"], ["Expires 1/31/27", "2027-01-31"], ["Jan 5", "2027-01-05"], ["Dec 20", "2026-12-20"], ["5 February 2027", "2027-02-05"],
    ["7 days left", "2026-12-26"], ["Expires tomorrow", "2026-12-20"], ["2027-01-31T00:00:00Z", "2027-01-31"], ["2027-01-31T23:59:59", "2027-01-31"],
    [new Date(2027, 0, 31, 12).getTime(), "2027-01-31"], ["no date", null], ["13/45/2026", null], ["2/30/2027", null], [null, null],
  ]) assert.equal(text.parseDate(wording, REF), expected, String(wording));
  assert.equal(text.parseDate(new Date(2027, 0, 31, 23).toISOString(), REF), "2027-01-31"); // a moment: the local day
});

test("merchants", () => {
  assert.equal(text.merchantKey("Lowe\u2019s"), "lowes");
  assert.equal(text.merchantKey("LOWES.com"), "lowes");
  const state = store.empty();
  store.saveOffers(state, "capitalone", ["1800contacts", "Homedepot", "Thenorthface", "Att", "Samplestore"].map(merchant => offer({ merchant })));
  store.saveOffers(state, "rakuten", ["1-800 Contacts", "The Home Depot"].map(merchant => offer({ merchant })));
  store.saveOffers(state, "citi", ["homedepot.com", "sampleshop.com"].map(merchant => offer({ merchant })));
  assert.deepEqual(Object.fromEntries(open(state).map(o => [o.merchant_as_given, o.merchant])), {
    "1800contacts": "1-800 Contacts", "1-800 Contacts": "1-800 Contacts", Homedepot: "The Home Depot", "The Home Depot": "The Home Depot",
    "homedepot.com": "The Home Depot", Thenorthface: "The North Face", Att: "AT&T", Samplestore: "Samplestore", "sampleshop.com": "Sampleshop" });
});

test("the same offer is stored once, and its status follows the bank", () => {
  const state = store.empty();
  assert.deepEqual(plain(store.saveOffers(state, "amex", [offer(), offer()])), { new: 1, updated: 1, skipped: 0 });
  store.saveOffers(state, "amex", [offer({ status: "added" })]);
  assert.deepEqual(open(state).map(o => o.status), ["added"]);
  store.saveOffers(state, "amex", [offer({ card_last4: "1111" }), offer({ reward_text: "12% back" }), offer({ expires_on: inDays(40) })]);
  assert.equal(open(state).length, 4);
});

test("a date that shifts by a day or is missing does not duplicate", () => {
  const state = store.empty();
  store.saveOffers(state, "capitalone", [offer(), offer({ expires_on: inDays(11) }), offer({ expires_on: null })]);
  assert.equal(open(state).length, 1);
});

test("used survives a rescan; bad offers are skipped", () => {
  const state = store.empty();
  assert.deepEqual(plain(store.saveOffers(state, "chase", [{}, null, offer(), { merchant: "No reward" }])), { new: 1, updated: 0, skipped: 3 });
  state.offers[0].status = "used";
  store.saveOffers(state, "chase", [offer({ status: "added" })]);
  assert.equal(state.offers[0].status, "used");
});

test("expire, then delete", () => {
  const state = store.empty();
  store.saveOffers(state, "amex", [offer(), offer({ merchant: "Undated", expires_on: null })]);
  store.housekeeping(state, limits, inDays(10));
  assert.equal(open(state).length, 2); // still valid on its last day
  store.housekeeping(state, limits, inDays(11));
  assert.deepEqual(open(state).map(o => o.merchant), ["Undated"]);
  store.housekeeping(state, limits, inDays(30));
  assert.equal(open(state).length, 1);
  store.housekeeping(state, limits, inDays(31));
  assert.equal(open(state).length, 0);
  store.housekeeping(state, limits, inDays(40));
  assert.equal(state.offers.length, 2);
  store.housekeeping(state, limits, inDays(41));
  assert.deepEqual(plain(state.offers).map(o => o.merchant), ["Undated"]);
  store.housekeeping(state, limits, inDays(61));
  assert.equal(state.offers.length, 0);
});

test("a failed scan keeps the offers and marks only its own source stale", () => {
  const state = store.empty();
  for (const source of ["amex", "chase"]) store.receive(state, { source, offers: [offer()] }, limits);
  store.receive(state, { source: "chase", offers: [], error: "Signed out" }, limits);
  const chase = store.status(state, "chase", 48), amex = store.status(state, "amex", 48);
  assert.ok(chase.stale && chase.last_ok && chase.last_error === "Signed out" && chase.count === 1);
  assert.ok(!amex.stale && amex.count === 1);
  assert.match(store.receive(state, { source: "citi", offers: [{ x: 1 }] }, limits), /unreadable/);
});

test("a shopping site's rate ends when it changes or is no longer listed", () => {
  const state = store.empty(), rate = (merchant, reward_text, more) => ({ merchant, reward_text, card_name: "Rakuten online", ...more });
  store.saveOffers(state, "rakuten", [rate("A", "2% Cash Back"), rate("B", "3% Cash Back"), rate("C", "4% Cash Back", { expires_on: "2099-01-01" }), rate("D", "1% Cash Back")], "2026-12-18T09:00:00");
  store.saveOffers(state, "rakuten", [rate("A", "9% Cash Back"), rate("B", "3% Cash Back")], "2026-12-19T09:00:00");
  assert.equal(open(state).length, 4); // A's new rate replaced its old one
  assert.equal(store.retireUnseen(state, "rakuten", "2026-12-19T09:00:00"), 1);
  assert.deepEqual(open(state).map(o => [o.merchant, o.reward_value]).sort(), [["A", 9], ["B", 3], ["C", 4]]);
});

test("offers without a card give way to named ones", () => {
  const state = store.empty();
  store.receive(state, { source: "chase", offers: [offer({ card_last4: null })] }, limits);
  store.receive(state, { source: "chase", offers: [offer({ card_last4: "1111" })] }, limits);
  assert.deepEqual(open(state).map(o => o.card_last4), ["1111"]);
  store.receive(state, { source: "chase", offers: [offer({ card_last4: null })] }, limits); // the page was only opened
  assert.deepEqual(open(state).map(o => o.card_last4), ["1111"]);
});

test("versions", () => {
  assert.equal(newestRelease([{ tag_name: "v0.9.0" }, { tag_name: "v0.10.0" }, { tag_name: "nightly" }, {}, { tag_name: "v9.0.0", draft: true }]), "0.10.0");
  assert.equal(newestRelease([]), null);
  assert.ok(newerVersion("0.10.0", "0.9.3") && !newerVersion("0.9.3", "0.10.0") && !newerVersion("1.0.0", "1.0.0"));
});

test("every bank host in the settings is in the manifest", () => {
  const manifest = fs.readFileSync(path.join(ext, "manifest.json"), "utf8");
  for (const bank of Object.values(OFFERS_CONFIG.banks)) for (const host of plain(bank.hosts).filter(h => typeof h === "string")) assert.ok(manifest.includes(`https://${host}/`), host);
});

test("Rakuten is read by hand only", () => { // its terms prohibit automated collection
  const { rakuten } = plain(OFFERS_CONFIG.banks);
  assert.ok(rakuten.manual);
  for (const automatic of ["scroll", "pages", "urls", "capture", "foreground"]) assert.equal(rakuten[automatic], undefined, automatic);
});
