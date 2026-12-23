"use strict";
/*
 * Torrent provider for Nuvio.
 *
 * Reads magnet links from the public Torrentio API and returns them as
 * `torrent` streams: url = magnet, infoHash set. Nuvio's own P2P engine
 * (or a debrid service) plays them, so the internal player needs no addon.
 *
 * Runtime rules: no require(), no Buffer, no timers, fetch only,
 * never throw, export getStreams on module.exports and globalThis.
 */

var TORRENTIO = "https://torrentio.strem.fun";
var TMDB_FALLBACK_KEY = "439c478a771f35c05022f9feabcca01c";
var USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
var TRACKERS = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://tracker.openbittorrent.com:6969/announce",
];
var BUDGET_MS = 30000;
var START = 0;

function log() {
  var parts = ["[TorrentSearch]"];
  for (var i = 0; i < arguments.length; i++) parts.push(arguments[i]);
  try {
    console.log(parts.join(" "));
  } catch (e) {}
}

function budgetLeft() {
  if (!START) START = Date.now();
  return BUDGET_MS - (Date.now() - START);
}

function settings() {
  try {
    if (typeof globalThis !== "undefined" && globalThis.SCRAPER_SETTINGS) return globalThis.SCRAPER_SETTINGS;
  } catch (e) {}
  return {};
}

function cleanId(tmdbId) {
  var id = String(tmdbId || "").trim();
  id = id.replace(/^tmdb:/i, "").replace(/^movie:/i, "").replace(/^tv:/i, "");
  if (id.indexOf(":") >= 0) id = id.split(":")[0];
  return id;
}

function isTv(mediaType) {
  var t = String(mediaType || "").toLowerCase();
  return t === "tv" || t === "series" || t === "show";
}

function pad2(n) {
  n = String(n);
  return n.length < 2 ? "0" + n : n;
}

function firstMatch(re, s) {
  var m = re.exec(String(s || ""));
  return m ? m[1] : "";
}

function qualityOf(text) {
  var t = String(text || "");
  if (/2160p/i.test(t)) return "4K";
  if (/1080p|1080i/i.test(t)) return "1080p";
  if (/720p/i.test(t)) return "720p";
  if (/480p|576p/i.test(t)) return "480p";
  if (/\b4k\b|uhd/i.test(t)) return "4K";
  return "HD";
}

function sizeOf(text) {
  var m = /(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)\b/i.exec(String(text || ""));
  if (!m) return "";
  return m[1].replace(",", ".") + " " + m[2].toUpperCase();
}

function infoHashOf(text) {
  var m = /urn:btih:([a-zA-Z0-9]{32,40})/i.exec(String(text || ""));
  return m ? m[1].toLowerCase() : "";
}

function buildMagnet(hash, name) {
  var out = "magnet:?xt=urn:btih:" + hash;
  if (name) out += "&dn=" + encodeURIComponent(name);
  for (var i = 0; i < TRACKERS.length; i++) out += "&tr=" + encodeURIComponent(TRACKERS[i]);
  return out;
}

function streamTitle(title, mediaType, season, episode, year, quality, size) {
  var t = String(title || "Torrent");
  if (isTv(mediaType)) t += " S" + pad2(season || 1) + "E" + pad2(episode || 1);
  else if (year) t += " (" + year + ")";
  var bits = [t];
  if (quality) bits.push(quality);
  if (size) bits.push(size);
  return bits.join(" • ");
}

async function getJson(url) {
  try {
    var res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      redirect: "follow",
    });
    if (!res || res.status === 0 || !res.ok) {
      log("HTTP", res ? res.status : "no response", url);
      return null;
    }
    var text = await res.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch (e) {
    log("fetch error", url, e && e.message);
    return null;
  }
}

function tmdbKey() {
  var key = "";
  try {
    if (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) key = String(globalThis.TMDB_API_KEY);
  } catch (e) {}
  if (!key && settings().tmdbKey) key = String(settings().tmdbKey);
  return key || TMDB_FALLBACK_KEY;
}

async function tmdbMeta(tmdbId, mediaType) {
  var id = cleanId(tmdbId);
  if (!id || !/^\d+$/.test(id)) return null;
  var tv = isTv(mediaType);
  var url =
    "https://api.themoviedb.org/3/" +
    (tv ? "tv/" : "movie/") +
    id +
    "?language=en-US&append_to_response=external_ids&api_key=" +
    tmdbKey();
  var data = await getJson(url);
  if (!data) return null;
  var imdb = data.imdb_id || (data.external_ids && data.external_ids.imdb_id) || "";
  var title = tv ? data.name || data.original_name : data.title || data.original_title;
  var date = tv ? data.first_air_date : data.release_date;
  var year = date ? String(date).slice(0, 4) : "";
  return { imdb: imdb, title: title || "", year: year, tv: tv };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    START = Date.now();
    var cfg = settings();
    var maxStreams = parseInt(cfg.maxStreams, 10);
    if (isNaN(maxStreams) || maxStreams < 5) maxStreams = 25;
    if (maxStreams > 60) maxStreams = 60;

    var meta = await tmdbMeta(tmdbId, mediaType);
    if (!meta || !meta.imdb) {
      log("no IMDb id for", tmdbId);
      return [];
    }

    var path = meta.tv
      ? "series/" + meta.imdb + ":" + (parseInt(season, 10) || 1) + ":" + (parseInt(episode, 10) || 1)
      : "movie/" + meta.imdb;
    var data = await getJson(TORRENTIO + "/stream/" + path + ".json");
    if (!data || !data.streams || !data.streams.length) {
      log("no torrents for", meta.imdb);
      return [];
    }

    var streams = [];
    var used = {};
    for (var i = 0; i < data.streams.length && streams.length < maxStreams; i++) {
      var s = data.streams[i];
      if (!s) continue;
      var mine = String(s.name || "") + " " + String(s.title || "");
      var hash = s.infoHash ? String(s.infoHash).toLowerCase() : infoHashOf(s.url);
      if (!hash || hash.length < 32 || used[hash]) continue;
      used[hash] = true;

      var quality = qualityOf(mine);
      var size = sizeOf(mine);
      var seeds = firstMatch(/👤\s*(\d+)/, mine) || "0";
      var fileName = firstMatch(/📄\s*([^\n]+)/, mine) || "";
      if (fileName) fileName = fileName.split("\n")[0].trim();
      if (!fileName) fileName = (meta.title || "video") + "." + (quality === "4K" ? "2160p" : quality.toLowerCase()) + ".mkv";

      streams.push({
        name: "Torrent • " + seeds + " seeds",
        title: streamTitle(meta.title, mediaType, season, episode, meta.year, quality, size),
        url: buildMagnet(hash, fileName),
        infoHash: hash,
        quality: quality,
        size: size,
        language: "multi",
        type: "torrent",
        provider: "torrent-search",
        sources: TRACKERS.map(function (t) {
          return "tracker:" + t;
        }),
        behaviorHints: { filename: fileName, bingeGroup: "torrent-search" },
      });
    }

    log("streams:", streams.length, "for", meta.imdb);
    return streams;
  } catch (e) {
    log("error:", e && e.message);
    return [];
  }
}

function onSettings() {
  return [
    { type: "header", label: "Torrent search" },
    {
      type: "select",
      key: "maxStreams",
      label: "Maximum results",
      defaultValue: "25",
      options: [
        { label: "10", value: "10" },
        { label: "25", value: "25" },
        { label: "40", value: "40" },
      ],
    },
    { type: "text", key: "tmdbKey", label: "TMDB API key (optional)", placeholder: "leave empty to use the app key" },
  ];
}

if (typeof module !== "undefined" && module) {
  if (!module.exports) module.exports = {};
  module.exports.getStreams = getStreams;
  module.exports.onSettings = onSettings;
}
if (typeof globalThis !== "undefined") {
  globalThis.getStreams = getStreams;
  globalThis.onSettings = onSettings;
}
if (typeof global !== "undefined" && global && global !== globalThis) {
  global.getStreams = getStreams;
}
