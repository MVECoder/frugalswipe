# FrugalSwipe

**[Website](https://mvecoder.github.io/frugalswipe/)** | [Card offers guide](https://mvecoder.github.io/frugalswipe/card-offers-guide/) | [Download](https://github.com/MVECoder/frugalswipe/releases)

**Every card offer in one place.** One local list of the card-linked merchant offers on your own cards: Amex, Chase, Citi, Bank of America and Capital One, plus Capital One Shopping, PayPal, Rakuten and offers that arrive by email in Gmail. No hand entry, no running cost, and nothing leaves the PC unless you switch on the optional Google Sheet copy.

- **Chrome extension:** reads the offers pages in your own signed-in browser, keeps the offers in that browser and shows them in its dashboard. It works on its own.
- **Optional service (Windows, Python):** a small helper on `127.0.0.1:8477` that fetches issuer mails from Gmail and can copy the list to a Google Sheet. It keeps no offers.

> **Status: early.** Confirmed on live accounts: Chase, Citi, Capital One, Capital One Shopping, PayPal, Rakuten and Gmail. Amex and Bank of America are tested only against mocked pages.
> This project is not affiliated with any bank. A bank's terms may restrict automated access, including reading pages with an extension. Check them and use it at your own risk.

## Install

Needs Chrome or Edge 120 or newer.

1. Download `frugalswipe-….zip` from the [latest release](https://github.com/MVECoder/frugalswipe/releases) and unpack it to a folder you will keep, or clone this repository.
2. In `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the `extension` folder.
3. Sign in to your banks as usual, open the extension, untick the sites you do not use, and press **Scan all ticked**. **Open dashboard** shows the list.

Removing the extension deletes its stored offers. A new scan brings them back.

## Gmail and Google Sheets (optional, Windows)

Needs Python 3.11 or newer. Run these in PowerShell from the project folder.

1. Set up Python:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
   ```
2. Create a Gmail app password at <https://myaccount.google.com/apppasswords> (needs 2-Step Verification) and store it in Windows Credential Manager:
   ```powershell
   .venv\Scripts\python -m frugalswipe set-gmail
   ```
3. Start the service now and at every logon:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1
   ```
4. Print the secret the extension needs, paste it in the popup under **Settings**, and press **Test**:
   ```powershell
   .venv\Scripts\python -m frugalswipe secret
   ```

Gmail is then checked every hour while the browser is open, and with every **Scan all ticked**. The mailbox is opened read-only. The dashboard also offers to put the Gmail label `FrugalSwipe-Expired` on mails whose offers have all ended, so you can review and delete them yourself.

**Google Sheet.** Create a Google Cloud service account with the Sheets API enabled, save its key as `data/service-account.json`, share a blank sheet with the account's email address, and put the sheet's ID in `config.json` as `"sheet_id"`. The first tab is overwritten every hour.

**Service settings.** Copy `config.example.json` to `config.json` and keep only the lines you change. Restart the service afterwards. If you change the port, change it in the popup too.

To remove the logon task:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall-task.ps1
```

## Update

The popup and the dashboard say when a new version is out. On Windows, the command below downloads the newest release, or runs `git pull` in a clone, and restarts the service if you use it. Your offers and settings stay.
```powershell
powershell -ExecutionPolicy Bypass -File scripts\update.ps1
```
Anywhere else, unpack the new release over the same folder. Then open the popup and press **Reload**.

## What to expect

| Source | What is read |
|---|---|
| Amex | Every card, available and added |
| Chase | Every card |
| Citi | Each card in the page's card menu |
| Bank of America | All offers (they are per customer, not per card) |
| Capital One | Up to 5 pages per card, plus the added ones of the card the page shows |
| Capital One Shopping | The home page, scrolled for up to 6 minutes or until it adds no more |
| PayPal | The offers on the Offers page, in a tab that is shown while it scans |
| Rakuten | Only the page you have open, when you press **Read page**: in-store offers, raised rates or all stores |
| Gmail (optional) | Issuer mails that name a merchant and a reward |

- **Check sign-ins** opens each ticked bank's offers page briefly and says whether you are signed in. Every scan checks this first, too.
- Banks are scanned side by side. **Stop** ends one without touching the others.
- A scan you start shows the Bank of America, Capital One Shopping and PayPal tabs one after another, because their offers load only while the page is visible. A scheduled scan runs in the background and gets only the first offers. Leave such a tab in front until it closes.
- A scan you start leaves a signed-out bank's tab open, so you can sign in there and scan that bank again.
- Scheduled scans need the browser open and the bank session still signed in. Otherwise the source is marked stale and its stored offers stay.
- It is read-only: it never adds an offer to a card. You do that on the bank's page.
- An offer without a date expires 30 days after it was last seen. Expired offers are deleted after another 30 days.
- "Mark used" is your own mark. A scan does not change it.
- Capital One Shopping and Rakuten's online rates are earned by shopping through their sites, not linked to a card. Untick **Shopping sites** to hide them.
- Rates on the three shopping sites mostly have no end date. For Capital One Shopping and PayPal, one that a complete scan no longer finds is marked expired at once. A Rakuten rate is replaced when you read the page again, or expires 30 days after it was last seen.
- Rakuten's terms prohibit automated collection, so it is never scanned, checked or scheduled. Open its [in-store offers](https://www.rakuten.com/in-store), [raised rates](https://www.rakuten.com/f/promotion) or [all stores](https://www.rakuten.com/f/allstores), scroll to load what you want, then press **Read page** in the popup. Whether that satisfies the terms is for you to judge.

## Privacy

- Offers stay in your browser's storage on this PC. Nothing goes to a cloud service unless you set up the Google Sheet copy.
- The extension never reads, stores or sends passwords, cookies, browser storage or authorization headers.
- For Chase it reads one request header, `path-params`, which holds account identifiers and no credentials. It is used inside the page and never stored.
- Once a day it asks GitHub for the newest version number. The request holds no offer or account data. Switch it off in the popup's settings.
- Stored: merchant, reward, dates, card name and last four digits. With Gmail: the subject, sender and date of issuer mails, never their text.
- The optional service listens only on this PC, answers only calls with the shared secret, and fetches only mails from the senders in `extension/senders.json`.

## Fixing a broken bank

The popup and the dashboard show the error per bank. The dashboard's **Log** has more.

1. Open the bank's offers page, press F12, choose **Network**, filter by **Fetch/XHR**, and find the response that contains the offers.
2. If its address changed, edit that bank's `capture` (and `urls`) in `extension/config.js`. Selectors are in the same place.
3. If the field names changed, edit `extension/banks/<bank>.js`.
4. Run the tests, then press the reload arrow on `chrome://extensions`.

Never paste a real response into an issue or a test: it holds account data. Copy its shape and make up the values.

## Adding a bank

1. Add an entry to `extension/config.js`: `name`, `offersUrl`, `hosts`, `capture`, and `urls` if the scan needs its own requests.
2. Add `extension/banks/<bank>.js` with `parse(captures)`, which returns `{merchant, reward_text, expires_on, status, card_name, card_last4}` per offer, and `followUps(captures)`, which returns the next read requests or `[]`.
3. Add the host to the first two `content_scripts` entries in `extension/manifest.json`, and the new file to the second one.
4. Add a test with made-up data to `tests/banks.test.js`.

For an email sender, add a line to `extension/senders.json` and a made-up `.eml` to `tests/eml`, then run `python tests/test_gmail.py` to refresh `tests/mails.json`.

## Development

Where things are: `extension/normalize.js` interprets rewards and dates, `merchants.js` the names, `email.js` the mails, `store.js` keeps the offers, `background.js` runs the scans. `frugalswipe/` is the optional service.

```powershell
node --test "tests/*.test.js"
```
```powershell
.venv\Scripts\python -m pip install -r requirements-dev.txt
```
```powershell
.venv\Scripts\python -m pytest -q
```

To publish a version: set it in `extension/manifest.json` (the only place), add its section to `CHANGELOG.md`, commit, and push a tag such as `v0.5.0`. GitHub runs the tests and publishes the release.

## Similar projects

- [Universal Offer Hub](https://github.com/pateljay134/Universal-Offer-Hub): extension only, adds offers for you; Chase, Amex, Capital One and store coupons.
- [offerhound](https://github.com/rajkumaar23/offerhound): self-hosted, signs in to the sites itself, sources defined in YAML.
- [offers-camp](https://github.com/yyss8/offers-camp): userscript plus a self-hosted or cloud dashboard; Amex, Chase, Citi.

This one is read-only, covers Citi and Bank of America as well, and reads offers from Gmail.

## License

[MIT](LICENSE)

## Credits

What the bank pages return was learned from these MIT-licensed projects; the code here was written separately:
[nextcard-sync](https://github.com/affil-ai/nextcard-sync), [offers-camp](https://github.com/yyss8/offers-camp), [amex-assistant](https://github.com/olddonkey/amex-assistant), [finstracker-extension](https://github.com/egomez3412/finstracker-extension).
