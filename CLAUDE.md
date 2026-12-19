# FrugalSwipe

Repo: `MVECoder/frugalswipe`, **public: every push is**. Read README.md first; it covers layout, limits and how to fix or add a bank.

Rules that must hold:
- One version: the extension must work on its own. The Python service is an optional helper (Gmail, Google Sheets) without offer logic or stored offers.
- The extension never reads cookies, storage, form fields or authorization headers, and never stores a page's own URL (bank URLs can hold session tokens).
- Read-only. It never adds (activates) an offer; do not add that feature.
- Nothing leaves the PC except the daily version check and the optional Sheet copy.
- The service listens on 127.0.0.1 only (`config.HOST` is not a setting), needs the secret for every call, and fetches mails only from `extension/senders.json`.
- Shopping sites (`STORES` in store.js, `banks/stores.js`) are read from the page only; an undated rate missing from a complete scan is expired.
- Rakuten (`manual: true` in config.js) is never scanned, scheduled or checked: no tabs, page loads, scrolling or clicks of ours. Only the open page is read, when the person presses the button. Keep it that way.
- One broken bank or email must not stop the others, and must not delete stored offers.
- No real account data, tokens or personal mail in the repo. Test data is made up.
- Reward, date and mail wording is interpreted only in `extension/normalize.js` and `email.js`; bank parsers just pick out fields. Display names come only from `merchants.js`.
- Only the service worker writes `data`, inside `serial()`.
- `extension/config.js` is the only place for bank URLs, endpoints and selectors. Do not list one file in both
  `content_scripts` entries of the manifest: Chrome injects it only once per page.
- The version is only in `extension/manifest.json`; raise it with every change to the extension, or a loaded copy cannot be told from a new one; releases come from a `v*` tag.
- The help window in `dashboard.html` must match the expiry rules and privacy behavior.

Checks: `node --test "tests/*.test.js"` and `.venv\Scripts\python -m pytest -q`.
