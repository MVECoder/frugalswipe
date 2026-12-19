/* Runs on the banks' sign-in pages (see manifest.json) and reads nothing there. If a scan's tab
   stays on one, the bank is signed out. The wait skips pages that only pass through. */
setTimeout(() => chrome.runtime.sendMessage({ type: "signedOut" }).catch(() => {}), 3000);
