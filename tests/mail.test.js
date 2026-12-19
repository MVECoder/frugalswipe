// The mails are made up. tests/mails.json is what the service makes of tests/eml (see tests/test_gmail.py).
const test = require("node:test"), assert = require("node:assert"), fs = require("node:fs"), path = require("node:path");
const { ext, load, plain } = require("./load.js");
const { offersMail: mail, offersStore: store } = load("config.js", "normalize.js", "merchants.js", "store.js", "email.js");
const { senders } = JSON.parse(fs.readFileSync(path.join(ext, "senders.json"), "utf8"));
const mails = JSON.parse(fs.readFileSync(path.join(__dirname, "mails.json"), "utf8"));
const parse = name => plain(mail.parse(mails[name], senders));
const fetched = Object.entries(mails).map(([name, m], i) => ({ ...m, id: String(1000 + i), link: `https://mail.google.com/mail/#all/${name}` }));

test("offer grids", () => {
  const shopping = parse("capitalone_shopping");
  assert.deepEqual(Object.fromEntries(shopping.offers.map(o => [o.merchant, [o.reward_text, o.expires_on]])), {
    "Sample Hardware": ["Up to 9% back", "2026-12-17"], "Sample Garden": ["Up to 13% back", "2026-12-20"], "Sample Wireless": ["Up to $45 back", "2026-12-20"] });
  const card = parse("capitalone_merchant_offers").offers;
  assert.deepEqual(card.map(o => o.merchant).sort(), ["Sample Laptops", "Sample Pizza", "Sample Shoes"]);
  assert.ok(card.every(o => o.card_name === "Sample Card" && o.card_last4 === "0000"));
});

test("sentences", () => {
  for (const [name, ...expected] of [
    ["amex_invented", "Sample Grill", "2027-01-31", 20, 100, null],
    ["chase_invented", "Sample Market", "2027-01-15", 30, 150, null],
    ["bofa_invented", "Sample Coffee", "2026-12-31", 10, null, 5],
  ]) {
    const state = store.empty();
    store.saveOffers(state, "email", mail.parse(mails[name], senders).offers, mails[name].received);
    assert.deepEqual(plain(state.offers).map(o => [o.merchant, o.expires_on, o.reward_value, o.min_spend, o.max_reward]), [expected]);
  }
});

test("other mails", () => {
  assert.equal(parse("citi_unreadable").outcome, "unparsed");
  assert.equal(parse("referral_ignored").outcome, "ignored");
  assert.equal(mail.parse({ ...mails.chase_invented, sender: "deals@notchase.com" }, senders).outcome, "ignored");
});

test("a batch is stored once, and a broken mail does not stop the others", () => {
  const state = store.empty(), batch = [...fetched, { id: "99", link: "https://mail.google.com/", sender: "", subject: "(could not be read)", received: mails.chase_invented.received, text: "", error: "error: x" }];
  assert.deepEqual(plain(mail.receive(state, batch, senders, 100000)), { parsed: 5, unparsed: 2, ignored: 1, offers: 9 });
  assert.equal(mail.receive(state, batch, senders, 100000).offers, 0);
  assert.equal(Object.keys(state.emails).length, 8);
  assert.equal(state.emails["99"].text, undefined); // a mail's text is never stored
  assert.ok(!JSON.stringify(state.emails).includes('"text"'));
});

test("mails whose offers have all ended", () => {
  const state = store.empty(), names = ids => plain(ids).map(id => fetched.find(m => m.id === id).link.split("/").pop()).sort();
  mail.receive(state, fetched, senders, 100000);
  assert.deepEqual(names(mail.ended(state, "2026-12-19")), []); // one offer in the Shopping mail is still good until Dec 20
  assert.deepEqual(names(mail.ended(state, "2027-01-01")), ["bofa_invented", "capitalone_shopping"]); // a mail with an undated offer is left alone
  for (const id of mail.ended(state, "2027-01-01")) state.emails[id].labeled = true;
  assert.equal(mail.ended(state, "2027-01-01").length, 0);
});
