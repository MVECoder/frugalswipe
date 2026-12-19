# FrugalSwipe

Repo: `MVECoder/frugalswipe`. Read README.md first; it covers layout, limits and how to fix or add a bank.

Rules that must hold:
- The service listens on 127.0.0.1 only. `config.HOST` is not a setting.
- The extension never reads cookies, storage, form fields or authorization headers, and never stores a page's own URL (bank URLs can hold session tokens).
- Read-only. It never adds (activates) an offer; do not add that feature.
- Shopping sites (`STORES` in db.py, `banks/stores.js`) are read from the page only; an undated rate missing from a complete scan is expired.
- One broken bank or email must not stop the others, and must not delete stored offers.
- No real account data, tokens or personal mail in the repo. Test data is made up.
- Merchant display names come only from `frugalswipe/merchants.py`; the stored name stays as the source gave it.
- Reward and date wording is interpreted only in `frugalswipe/normalize.py`; bank parsers just pick out fields.
- The repo is public: every push is. The version is only in `extension/manifest.json`; releases come from a `v*` tag.
- `extension/config.js` is the only place for bank URLs, endpoints and selectors. Do not list one file in both
  `content_scripts` entries of the manifest: Chrome injects it only once per page.

Checks: `.venv\Scripts\python -m pytest -q` and `node --test tests/`.
Dashboard with made-up data: `.venv\Scripts\python -m frugalswipe run --demo` (uses its own database).
