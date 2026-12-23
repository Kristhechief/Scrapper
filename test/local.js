/*
 * Local test harness for providers/1tamilmv.js
 *
 *   npm install cheerio
 *   node test/local.js 550 movie 0 0
 *   node test/local.js 1399 tv 1 1
 *
 * Node 18+ supplies a global fetch, so the provider code runs almost
 * unchanged. Its cheerio calls stay inside the subset that the Nuvio
 * runtime polyfill supports.
 */

global.cheerio = require("cheerio");
const { getStreams } = require("../providers/1tamilmv.js");

const [id, type, season, episode] = process.argv.slice(2);

(async () => {
  const streams = await getStreams(
    id || "550",
    type || "movie",
    season ? Number(season) : null,
    episode ? Number(episode) : null
  );
  console.log("\n=== " + streams.length + " streams ===");
  for (const s of streams) {
    console.log(
      [s.type, s.quality, s.size, s.title, (s.url || "").slice(0, 110)].join(" | ")
    );
  }
})();
