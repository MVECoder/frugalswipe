/* Everything that changes when a bank changes its site: pages, endpoints, selectors, limits.
   Loaded by the content script, the service worker and the popup.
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
      offersUrl: "https://myaccounts.capitalone.com/accountSummary",
      hosts: ["myaccounts.capitalone.com", "capitaloneoffers.com"],
      entry: { host: "myaccounts.capitalone.com", linkPrefix: "https://capitaloneoffers.com/" },
      capture: { accounts: "/user-accounts", feed: "capitaloneoffers.com/feed/" },
      urls: { accounts: "https://capitaloneoffers.com/user-accounts", feed: "https://capitaloneoffers.com/feed/" },
      maxPages: 5, // per card
      dom: { tile: "[data-testid^='feed-tile-']", inner: ".standard-tile", addedHeading: "Added to Card" },
    },
  },
  settleMs: 3000,       // quiet time before captured data is parsed
  firstDataMs: 12000,   // wait for the page's own data before the scan asks for more
  requestGapMs: 700,    // pause between the scan's own requests
  scanTimeoutMin: 4,
  aliveMin: 0.5,        // how often to check that a scan is still on the bank's offers page (0.5 is Chrome's minimum)
};

/** Bank key for a hostname, or null. */
globalThis.offersBankForHost = host => Object.keys(OFFERS_CONFIG.banks).find(key =>
  OFFERS_CONFIG.banks[key].hosts.some(h => h instanceof RegExp ? h.test(host) : h === host)) ?? null;
