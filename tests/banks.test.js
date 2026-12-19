// Run with:  node --test tests/
// The bank data here is made up in the shape each bank's page uses. No real account data.
const test = require("node:test"), assert = require("node:assert"), fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");

const ext = path.join(__dirname, "..", "extension");
const context = vm.createContext({ URL, URLSearchParams, console, location: { href: "https://capitaloneoffers.com/feed?viewInstanceId=v1" } });
for (const f of ["config.js", "lib.js", ...fs.readdirSync(path.join(ext, "banks")).map(f => `banks/${f}`)])
  vm.runInContext(fs.readFileSync(path.join(ext, f), "utf8"), context, { filename: f });
const banks = vm.runInContext("OFFERS_BANKS", context);
const plain = value => JSON.parse(JSON.stringify(value)); // objects from another vm context
const cap = (kind, json, more = {}) => ({ kind, path: "/x", status: 200, request: null, headers: {}, json, ...more });

test("every configured bank has a parser, and empty input is harmless", () => {
  for (const key of Object.keys(vm.runInContext("OFFERS_CONFIG.banks", context))) {
    assert.deepEqual(plain(banks[key].parse([])), []);
    assert.ok(Array.isArray(plain(banks[key].followUps([]))));
    assert.deepEqual(plain(banks[key].parse([cap("offers", null, { status: 500 })])), []);
  }
});

test("amex", () => {
  const { amex } = banks;
  const member = cap("member", { accounts: [{ account_token: "T1", product: { description: "Gold Card" }, account: { display_account_number: "00005" } }] });
  const offer = { offerId: "o1", offerType: "MERCHANT", title: "Sample Grill", shortDescription: "Spend $100 or more, earn $20 back", expiration: { text: "Expires 1/31/27" } };
  assert.match(plain(amex.followUps([]))[0].url, /\/member$/);
  const first = plain(amex.followUps([member])).map(r => JSON.parse(r.body));
  assert.deepEqual(first.map(b => b.requestType), ["OFFERSHUB_LANDING", "ADDEDTOCARD_LANDING"]);
  const hub = (request, json) => cap("hub", json, { request: { accountNumberProxy: "T1", ...request } });
  const captures = [member,
    hub({ requestType: "OFFERSHUB_LANDING", offerPage: "page1" }, { recommendedOffers: { offersList: { page1: [offer, { ...offer, offerType: "AD" }] } } }),
    hub({ requestType: "ADDEDTOCARD_LANDING" }, { addedToCardViewAll: { offersList: { page1: [{ ...offer, offerId: "o2", title: "Sample Hotel" }] } } })];
  assert.deepEqual(plain(amex.followUps(captures)).map(r => JSON.parse(r.body).offerPage), ["page2"]);
  captures.push(hub({ requestType: "OFFERSHUB_LANDING", offerPage: "page2" }, { recommendedOffers: { offersList: { page2: [] } } }));
  assert.equal(amex.followUps(captures).length, 0);
  const got = plain(amex.parse(captures));
  assert.deepEqual(got.map(o => [o.merchant, o.status, o.card_name, o.card_last4]), [["Sample Grill", "available", "Gold Card", "0005"], ["Sample Hotel", "added", "Gold Card", "0005"]]);
});

test("chase reads each card once, with the page's own request path", () => {
  const { chase } = banks;
  const accounts = cap("accounts", { accounts: [{ id: 11, groupType: "CARD", mask: "1111", nickname: "Freedom" }, { id: 22, groupType: "CARD", mask: "2222", nickname: "Sapphire" }, { id: 33, groupType: "DDA", mask: "3333" }] });
  const read = (id, status) => cap("offers", { customerOffers: [{ customerOfferSessionTokenIdentifier: "s", offers: [{
    offerIdentifier: "o", recommendationIdentifier: "r", offerStatusName: status, merchantDetails: { merchantName: "Sample Coffee" },
    offerDisplayDetails: { offerHeaderText: "10% cash back" }, offerDetails: { offerEndTimestamp: "2027-01-31T00:00:00Z", offerOptions: [{ maximumRewardOfferAmount: 5 }] } }] }] },
    { path: "/svc/gw/customer-offers", headers: { "path-params": JSON.stringify({ enterprisePartyIdentifier: 9, primaryDigitalAccountIdentifierList: [id] }) } });
  const next = plain(chase.followUps([accounts, read(11, "NEW")]));
  assert.equal(next.length, 1);
  assert.ok(next[0].url.startsWith("/svc/gw/customer-offers?"));
  assert.deepEqual(JSON.parse(next[0].headers["path-params"]).primaryDigitalAccountIdentifierList, [22]);
  const both = [accounts, read(11, "NEW"), read(22, "ACTIVATED")];
  assert.equal(chase.followUps(both).length, 0);
  assert.deepEqual(plain(chase.parse(both)).map(o => [o.card_name, o.card_last4, o.status, o.max_reward]), [["Freedom", "1111", "available", 5], ["Sapphire", "2222", "added", 5]]);
});

test("citi", () => {
  const offers = cap("offers", { cardArtDetails: [{ displayProductName: "Double Cash - 4444", accountId: "A" }],
    merchantOffers: [{ offers: [{ merchantName: "Sample Shoes", offerTitle: "15% Back", offerEndDate: "2027-01-15", enrollmentStatus: "ENROLLED" }] }] }, { request: { accountId: "A" } });
  assert.deepEqual(plain(banks.citi.parse([offers])), [{ merchant: "Sample Shoes", reward_text: "15% Back", expires_on: "2027-01-15", status: "added", card_name: "Double Cash", card_last4: "4444" }]);
});

test("bofa", () => {
  const search = cap("search", { total: 2, offers: [{ offer_id: 1, merchant_name: "Sample Pizza", reward_type: "PERCENTAGE", reward_rate: 7, maximum_reward_per_transaction: 4, expiration_date: "2027-01-10", is_activated: true }] });
  const [o] = plain(banks.bofa.parse([search]));
  assert.deepEqual([o.merchant, o.reward_type, o.reward_value, o.max_reward, o.status], ["Sample Pizza", "percent", 7, 4, "added"]);
  assert.equal(banks.bofa.more([search]), true);
  assert.equal(banks.bofa.more([search, cap("search", { total: 2, offers: [{ offer_id: 2 }] })]), false);
});

test("capital one follows the cursor for each account", () => {
  const { capitalone } = banks;
  const accounts = cap("accounts", [{ accountReferenceId: "a/1", productName: "Venture", last4: "7777" }]);
  const feed = cursor => cap("feed", { data: { rows: [{ tile: { merchantTLD: "sample-store.com", buttonText: "Up to 5% back" } }] }, cursor }, { path: "/feed/a%2F1" });
  assert.match(plain(capitalone.followUps([accounts]))[0].url, /\/feed\/a%2F1\?.*viewInstanceId=v1/);
  assert.match(plain(capitalone.followUps([accounts, feed("c2")]))[0].url, /cursor=c2/);
  assert.equal(capitalone.followUps([accounts, feed("c2"), feed(null)]).length, 0);
  assert.deepEqual(plain(capitalone.parse([accounts, feed(null)])), [{ merchant: "Sample Store", reward_text: "Up to 5% back", expires_on: null, status: "available", card_name: "Venture", card_last4: "7777" }]);
});

test("chase names cards from the page's own list when the account list does not", () => {
  const { chase } = banks;
  const read = (cardLabel, id) => cap("offers", { customerOffers: [{ offers: [{ offerStatusName: "NEW", merchantDetails: { merchantName: "Cafe" }, offerDisplayDetails: { offerHeaderText: "10% cash back" } }] }] },
    { cardLabel, headers: { "path-params": JSON.stringify({ primaryDigitalAccountIdentifierList: [id] }) } });
  const reads = [read("Freedom (...1111)", 1), read("Ink Business\u20262222", 2)];
  assert.deepEqual(plain(chase.parse(reads)).map(o => [o.card_name, o.card_last4]), [["Freedom", "1111"], ["Ink Business", "2222"]]);
  const preview = { ...reads[0], cardLabel: undefined };
  assert.equal(chase.parse([preview, ...reads]).length, 2); // the overview's preview names no card
  assert.equal(chase.parse([preview]).length, 1);
});
