# Changes

## 0.6.3

- A scan you start leaves a signed-out bank's tab open, so you can sign in there. Scheduled scans still close it.
- Fixed: a tab you opened while a scan ran could be closed when that scan ended.

## 0.6.2

- The extension works on its own: it stores the offers and has the dashboard. Python is needed only for Gmail and Google Sheets.
- After updating, reload the extension and scan once. Offers stored by the older service are not taken over; its file `data/offers.db` is no longer used and can be deleted.
- The dashboard is opened from the popup. The old address, `http://127.0.0.1:8477`, no longer shows it.
- Rakuten is no longer scanned, because its terms prohibit automated collection. Open one of its offer pages and press **Read page** in the popup to store what is on it.
- The dashboard has a log, and a button that labels mails with ended offers in Gmail (was the `label-expired` command).
- Fixed: opening the Chase offers page without scanning listed its offers a second time, without a card.
- Capital One offers use the merchant name Capital One gives, not one made from its web address. Scan Capital One once after updating.
- Fixed: dates such as "5 February 2027" were read as February 20.

## 0.5.0

First public release. Early: see the status note in the README for what is confirmed on live accounts.

- Collects offers from Amex, Chase, Citi, Bank of America, Capital One, Capital One Shopping, PayPal, Rakuten and Gmail into one local dashboard.
- Says when a new version is out, and `scripts\update.ps1` installs it.
- The popup has a **Reload** button when new files are installed.
