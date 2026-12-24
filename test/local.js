/*
 * Local test runner for a Nuvio provider.
 *
 *   node test/local.js providers/1tamilmv.js 937020 movie
 *   node test/local.js providers/1tamilmv.js 343170 tv 1 1
 *   node test/local.js providers/torrents.js 157336 movie
 *
 * The runner copies the app sandbox:
 *   - the provider code is wrapped in a function
 *   - there is no `module`, no `require`, no `Buffer`, no timers
 *   - only fetch, console and the normal JS built-ins exist
 *
 * If `getStreams` is not on the sandbox object after the wrap, the
 * provider breaks the runtime contract and Nuvio would show 0 sources.
 */

const fs = require("fs");
const vm = require("vm");
const path = require("path");

const args = process.argv.slice(2);
const file = args[0] || "providers/1tamilmv.js";
const id = args[1] || "550";
const type = args[2] || "movie";
const season = args[3] ? Number(args[3]) : null;
const episode = args[4] ? Number(args[4]) : null;

const code = fs.readFileSync(path.resolve(file), "utf8");

const sandbox = { console, fetch, URL, TextDecoder, TextEncoder, atob, btoa };
sandbox.globalThis = sandbox;
sandbox.global = sandbox;
sandbox.window = sandbox;

vm.createContext(sandbox);

try {
  vm.runInContext("(function(){\n" + code + "\n})()", sandbox, { filename: file });
} catch (e) {
  console.log("LOAD FAILED:", e.message);
  process.exit(1);
}

if (typeof sandbox.getStreams !== "function") {
  console.log("FAIL: getStreams is not exported on globalThis. Nuvio finds 0 streams.");
  process.exit(1);
}

(async () => {
  const start = Date.now();
  const streams = await sandbox.getStreams(id, type, season, episode);
  const ms = Date.now() - start;
  console.log("\n=== " + (streams ? streams.length : 0) + " streams in " + ms + " ms ===");
  for (const s of streams || []) {
    console.log([s.type, s.quality, s.size, s.title, (s.url || "").slice(0, 100)].join(" | "));
    console.log("    name: " + String(s.name || "").replace(/\n/g, "\\n"));
  }
})();
