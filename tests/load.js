// Loads extension scripts the way the service worker does: plain scripts that share one global object.
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const ext = path.join(__dirname, "..", "extension");
exports.ext = ext;
exports.load = (...files) => {
  const context = vm.createContext({ URL, URLSearchParams, console, location: { href: "https://capitaloneoffers.com/feed?viewInstanceId=v1" } });
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(ext, f), "utf8"), context, { filename: f });
  return context;
};
exports.plain = value => JSON.parse(JSON.stringify(value)); // objects from another vm context
