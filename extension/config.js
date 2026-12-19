/* Everything that changes when a bank changes its site: pages, endpoints, selectors, limits.
   Loaded by the content script, the service worker, the popup and the dashboard.
   If a bank moves to a new host, also add that host to manifest.json. */
globalThis.OFFERS_CONFIG = {
  banks: {
    amex: {
      name: "Amex",
      offersUrl: "https://global.americanexpress.com/offers/eligible",
      hosts: ["global.americanexpress.com"],
      // Responses whose URL contains one of these are kept and handed to the parser.
      capture: {
        member: "/api/servicing/v1/member",
        hub: "/ReadOffersHubPresentation.web.v1",
        list: "/ReadCardAccountOffersList.v1",
      },
      // Requests the scan may make itself, from the page, with the page's own session.
      urls: {
        member: "https://global.americanexpress.com/api/servicing/v1/member",
        hub: "https://functions.americanexpress.com/ReadOffersHubPresentation.web.v1",
      },
      maxPages: 20,
    },
    chase: {
      name: "Chase",
      offersUrl: "https://secure.chase.com/web/auth/dashboard#/dashboard/merchantOffers/offer-hub",
      hosts: [/^secure[\w-]*\.chase\.com$/],
      capture: { accounts: "/dashboard/overview/accounts/list", offers: "/customer-offers" },
      // Chase says which card an offer list is for only in this request header (account ids, no credentials).
      captureHeaders: ["path-params"],
      urls: {
        accounts: "/svc/rr/accounts/secure/v1/dashboard/overview/accounts/list",
        gateways: "/svc/", // offer reads repeat the path the page itself used
      },
      offersQuery: "offer-count=&offerStatusNameList=NEW,ACTIVATED,SERVED&source-application-system-name=CHASE_WEB&source-request-component-name=OFFERS_HUB_CAROUSELS&is-include-summary=true",
      // When the account list does not name the cards, the scan visits each card's offers page.
      cards: {
        overview: "#/dashboard/overview", hub: "#/dashboard/merchantOffers/offer-hub",
        account: "button[data-testid^='accounts-name-link-button-']", // its data-testid ends with the account id
        shown: "button[data-testid='account-selector-trigger']",
        option: "#accountSelectorSheet li[role='option'], [data-testid='account-selector-sheet'] li[role='option']",
        sheet: "#accountSelectorSheet, [data-testid='account-selector-sheet']", close: "button[aria-label='Select here to close.']",
      },
      timeoutMin: 7,
      headers: { "x-jpmc-csrf-token": "NONE", "x-jpmc-channel": "id=C30", "channel-identifier": "C30", "channel-type": "WEB" },
    },
    citi: {
      name: "Citi",
      offersUrl: "https://online.citi.com/US/ag/products-offers/merchantoffers",
      hosts: ["online.citi.com"],
      capture: { accounts: "/dashboardTiles/accountDetails", offers: "/merchantOffers/retrieve" },
      // Citi's requests need session headers, which this extension does not read. The scan picks each
      // card in the page's own card menu instead and lets the page fetch.
      cardMenu: { open: "[id$='cds-dropdown']", option: "[id$='-listbox'][role='listbox'] li[role='option']" },
    },
    bofa: {
      name: "Bank of America",
      offersUrl: "https://secure.bankofamerica.com/customer-deals/",
      hosts: ["secure.bankofamerica.com", "deals.merchant-rewards.com"],
      // The offers live on a partner site reached from the first page.
      entry: { host: "secure.bankofamerica.com", linkPrefix: "https://deals.merchant-rewards.com/" },
      capture: { search: "/api/offers-search", details: "/api/offers-details" },
      // Offers load while scrolling, which Chrome suspends in background tabs: "Scan now" shows this tab.
      scroll: true,
      foreground: true,
    },
    capitalone: {
      name: "Capital One",
      offersUrl: "https://capitaloneoffers.com/",
      hosts: ["capitaloneoffers.com"],
      capture: { accounts: "/user-accounts", feed: "capitaloneoffers.com/feed/" },
      urls: { accounts: "https://capitaloneoffers.com/user-accounts", feed: "https://capitaloneoffers.com/feed/" },
      maxPages: 5, // per card
      dom: { tile: "[data-testid^='feed-tile-']", inner: ".standard-tile", addedHeading: "Added to Card" },
    },
    // Shopping sites (banks/stores.js): offers are read from the page, so there is nothing to capture.
    capitaloneshopping: {
      name: "Capital One Shopping",
      offersUrl: "https://capitaloneshopping.com/",
      hosts: ["capitaloneshopping.com"],
      dom: { tile: "[data-test-merchant-name]", top: "button[aria-label^='View '][aria-label*=' offer - ']", signIn: "a[href='/sign-in']" },
      // The page keeps adding offers while it is visible and scrolled.
      scroll: true,
      foreground: true,
      scrollWaitMs: 2500,
      scrollIdle: 12, // 30 seconds at the bottom without a new offer: the end
      timeoutMin: 7,
    },
    paypal: {
      name: "PayPal",
      offersUrl: "https://www.paypal.com/offers/",
      hosts: ["www.paypal.com"],
      dom: { tile: "[data-cy*='offer_card']:not([data-cy*='__']), section:has([data-cy*='auto_save']):not(:has(section))", state: "#client-data" },
      scroll: true,
      foreground: true, // a background tab got only the offers everyone sees
      scrollWaitMs: 1500,
    },
    rakuten: {
      name: "Rakuten",
      offersUrl: "https://www.rakuten.com/in-store",
      hosts: ["www.rakuten.com"],
      dom: { tile: "[data-testid='offer_tile']", online: "a[href*='-xfas']", signIn: "#header_sign_in_btn" },
      // Rakuten's terms prohibit automated collection. Only the page a person has open is read, when they press
      // the button in the popup: no tabs, page loads, scrolling, clicks, sign-in checks or schedule.
      manual: true,
    },
  },
  settleMs: 3000,       // quiet time before captured data is parsed
  firstDataMs: 12000,   // wait for the page's own data before the scan asks for more
  requestGapMs: 700,    // pause between the scan's own requests
  scanTimeoutMin: 4,
  aliveMin: 0.5,        // how often to check that a scan is still on the bank's offers page (0.5 is Chrome's minimum)

  settings: { port: 8477, secret: "", enabled: {}, schedule: false, everyHours: 12, updates: true }, // until changed in the popup
  noExpiryDays: 30,     // an offer without an end date expires this long after it was last seen
  purgeAfterDays: 30,   // expired and used offers are deleted this long after their end
  staleAfterHours: 48,
  logLines: 300,
  releases: { api: "https://api.github.com/repos/MVECoder/frugalswipe/releases?per_page=20", page: "https://github.com/MVECoder/frugalswipe/releases/tag/v" },
};

/** Bank key for a hostname, or null. */
globalThis.offersBankForHost = host => Object.keys(OFFERS_CONFIG.banks).find(key =>
  OFFERS_CONFIG.banks[key].hosts.some(h => h instanceof RegExp ? h.test(host) : h === host)) ?? null;

/** "0.10.0" is newer than "0.9.0". */
globalThis.newerVersion = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number), i = x.findIndex((n, k) => n !== (y[k] ?? 0)); return i >= 0 && x[i] > (y[i] ?? 0); };
/** The newest version in GitHub's release list, pre-releases included, or null. */
globalThis.newestRelease = releases => releases.filter(r => !r.draft).map(r => /^v(\d+\.\d+\.\d+)$/.exec(r.tag_name ?? "")?.[1]).filter(Boolean)
  .reduce((best, v) => !best || newerVersion(v, best) ? v : best, null);
