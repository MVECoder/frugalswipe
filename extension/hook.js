/* Runs inside the bank page. Copies the JSON answers of the offer endpoints named in config.js to
   the content script, and makes the scan's own requests. It never reads cookies, storage, form
   fields or authorization headers. */
(() => {
  if (window.__offersHook) return;
  window.__offersHook = true;
  // The content script hands over its bank's settings. Chrome injects a file only once per page, so
  // config.js cannot be listed for both. Both scripts run before the page's own code.
  let patterns = [], wantedHeaders = [], allowed = [];
  document.addEventListener("offers-config", event => {
    const cfg = JSON.parse(event.detail);
    patterns = Object.entries(cfg.capture);
    wantedHeaders = cfg.captureHeaders || [];
    allowed = Object.values(cfg.urls || {}).map(absolute);
  });
  const kindOf = url => patterns.find(([, part]) => url.includes(part))?.[0];
  const absolute = url => { try { return new URL(url, location.href).href; } catch { return ""; } };

  function report(url, status, body, headers, text) {
    let json = null, request = null;
    try { json = JSON.parse(text); } catch { /* not JSON: reported as null */ }
    try { request = typeof body === "string" ? JSON.parse(body) : null; } catch { /* form body */ }
    const capture = { kind: kindOf(url), path: new URL(url).pathname, status, request, headers, json };
    window.postMessage({ offersHook: "capture", capture }, location.origin);
  }

  const originalFetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = absolute(input instanceof Request ? input.url : String(input));
    const wanted = kindOf(url);
    // A Request's body can be read only before it is sent.
    const copy = wanted && input instanceof Request && init?.body === undefined ? input.clone() : null;
    const response = await originalFetch.apply(this, arguments);
    if (wanted) (async () => {
      const sent = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
      const headers = Object.fromEntries(wantedHeaders.filter(h => sent.has(h)).map(h => [h, sent.get(h)]));
      const body = copy ? await copy.text() : init?.body;
      report(url, response.status, body, headers, await response.clone().text());
    })().catch(() => { /* never break the page */ });
    return response;
  };

  const { open, send, setRequestHeader } = XMLHttpRequest.prototype, seen = new WeakMap();
  XMLHttpRequest.prototype.open = function (method, url) {
    const full = absolute(String(url));
    if (kindOf(full)) seen.set(this, { url: full, headers: {} });
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const key = String(name).toLowerCase();
    if (seen.has(this) && wantedHeaders.includes(key)) seen.get(this).headers[key] = value;
    return setRequestHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const entry = seen.get(this);
    if (entry) this.addEventListener("load", () => {
      try {
        const text = this.responseType === "json" ? JSON.stringify(this.response) : this.responseText;
        report(entry.url, this.status, body, entry.headers, text);
      } catch { /* never break the page */ }
    });
    return send.apply(this, arguments);
  };

  // Scan requests: only URLs listed in config.js. Answers arrive through the fetch copy above.
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.offersHook !== "request") return;
    const { id, request } = event.data, url = absolute(request.url);
    let status = 0;
    if (allowed.some(prefix => url.startsWith(prefix))) {
      try {
        const r = await window.fetch(url, { method: request.method || "GET", headers: request.headers, body: request.body, credentials: "include" });
        status = r.status;
        await r.text(); // read to the end, so the copy is posted before "done"
      } catch { /* status 0 */ }
    }
    setTimeout(() => window.postMessage({ offersHook: "done", id, status }, location.origin), 50);
  });

  document.dispatchEvent(new CustomEvent("offers-config-wanted"));
})();
