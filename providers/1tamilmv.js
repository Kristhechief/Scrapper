"use strict";
/*
 * 1TamilMV provider for Nuvio (primary provider, torrents).
 *
 * Reads magnet links from the public Torrentio API and returns them as
 * `torrent` streams: url = magnet, infoHash set. Nuvio's own P2P engine
 * (or a debrid service) plays them, so the internal player needs no addon.
 *
 * Nuvio builds its badges from the text in name, title, description and
 * behaviorHints.filename. This file puts the release tokens (HDRip, x264,
 * AAC, 5.1, HDR) and the seed count in that text, so the badges show.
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
  var parts = ["[1TamilMV]"];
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

function optInt(v, dflt, min, max) {
  var n = parseInt(v, 10);
  if (isNaN(n)) return dflt;
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

/* ------------------------------------------------------------------ util */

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

/* -------------------------------------------------------- release parser */

// The tokens below are the words Nuvio turns into badges.
function sourceOf(t) {
  var s = String(t || "");
  if (/remux/i.test(s)) return "Remux";
  if (/blu-?ray|bdrip|brrip|bdremux/i.test(s)) return "BluRay";
  if (/web-?dl|webdl/i.test(s)) return "WEB-DL";
  if (/web-?rip|webrip/i.test(s)) return "WEBRip";
  if (/hdrip|hdtc/i.test(s)) return /hdtc/i.test(s) ? "HDTC" : "HDRip";
  if (/dvdrip|dvd-?scr/i.test(s)) return "DVDRip";
  if (/hdtv/i.test(s)) return "HDTV";
  if (/\bhq\s*clean\b|predvd/i.test(s)) return "HDRip";
  if (/\bhdts\b|\bts\b/i.test(s)) return "TS";
  if (/\bcam\b/i.test(s)) return "CAM";
  if (/\bscr\b|screener/i.test(s)) return "SCR";
  return "";
}

function codecOf(t) {
  var s = String(t || "");
  if (/\bav1\b/i.test(s)) return "AV1";
  if (/x265|h\.?265|hevc/i.test(s)) return /x265/i.test(s) ? "x265 HEVC" : "HEVC";
  if (/x264|h\.?264|avc/i.test(s)) return /x264/i.test(s) ? "x264 AVC" : "AVC";
  if (/divx/i.test(s)) return "DivX";
  if (/xvid/i.test(s)) return "XviD";
  if (/mpeg-?2|mpeg2/i.test(s)) return "MPEG2";
  return "";
}

function audioOf(t) {
  var s = String(t || "");
  if (/atmos/i.test(s)) return "Atmos";
  if (/truehd/i.test(s)) return "TrueHD";
  if (/dts-?hd\s*ma|dts-?x/i.test(s)) return "DTS-HD MA";
  if (/dts-?hd/i.test(s)) return "DTS-HD";
  if (/\bdts\b/i.test(s)) return "DTS";
  if (/dd\+|e-?ac-?3|eac3/i.test(s)) return "DD+";
  if (/\bdd\b|\bac-?3\b|dolby\s*digital/i.test(s)) return "DD";
  if (/\baac\b/i.test(s)) return "AAC";
  if (/flac/i.test(s)) return "FLAC";
  if (/opus/i.test(s)) return "OPUS";
  if (/mp3/i.test(s)) return "MP3";
  return "";
}

function channelsOf(t) {
  var s = String(t || "");
  if (/\b7\.1\b/.test(s)) return "7.1";
  if (/\b6\.1\b/.test(s)) return "6.1";
  if (/\b5\.1\b/.test(s)) return "5.1";
  if (/\b2\.0\b/.test(s)) return "2.0";
  return "";
}

function qualityOf(text) {
  var t = String(text || "");
  if (/2160p/i.test(t)) return "2160p";
  if (/1440p/i.test(t)) return "1440p";
  if (/1080p|1080i/i.test(t)) return "1080p";
  if (/720p/i.test(t)) return "720p";
  if (/576p/i.test(t)) return "576p";
  if (/480p/i.test(t)) return "480p";
  if (/360p/i.test(t)) return "360p";
  if (/\b4k\b|uhd/i.test(t)) return "2160p";
  if (/predvd/i.test(t)) return "480p";
  return "";
}

function hdrOf(t) {
  var s = String(t || "");
  var out = [];
  if (/\bdv\b|dovi|dolby[ ._-]?vision/i.test(s)) out.push("DV");
  if (/hdr10\+/i.test(s)) out.push("HDR10+");
  else if (/hdr10/i.test(s)) out.push("HDR10");
  else if (/\bhdr\b/i.test(s)) out.push("HDR");
  if (/10\s*-?\s*bit/i.test(s)) out.push("10bit");
  return out;
}

function extraFlagsOf(t) {
  var s = String(t || "");
  var out = [];
  if (/\bimax\b/i.test(s)) out.push("IMAX");
  if (/\b(?:hfr|(?:48|60|120)\s*fps)\b/i.test(s)) out.push("60fps");
  if (/\bproper\b/i.test(s)) out.push("PROPER");
  if (/\brepack\d?\b/i.test(s)) out.push("REPACK");
  if (/\binternal\b/i.test(s)) out.push("INTERNAL");
  if (/\blimited\b/i.test(s)) out.push("LIMITED");
  if (/\b3d\b/i.test(s)) out.push("3D");
  return out;
}

var LANG_WORDS = [
  [/\btamil\b|\btam\b/i, "Tamil"],
  [/\btelugu\b|\btel\b/i, "Telugu"],
  [/\bhindi\b|\bhin\b/i, "Hindi"],
  [/\bmalayalam\b|\bmal\b/i, "Malayalam"],
  [/\bkannada\b|\bkan\b/i, "Kannada"],
  [/\benglish\b|\beng\b/i, "English"],
];

function languageOf(text, flags) {
  var t = String(text || "");
  var out = [];
  for (var i = 0; i < LANG_WORDS.length; i++) {
    if (LANG_WORDS[i][0].test(t) && out.indexOf(LANG_WORDS[i][1]) < 0) out.push(LANG_WORDS[i][1]);
  }
  if (/\bmulti\b|\bdual\s*audio\b/i.test(t) && out.indexOf("Multi") < 0) out.push("Multi");
  var f = String(flags || "");
  var map = [
    ["🇬🇧", "English"], ["🇺🇸", "English"], ["🇮🇳", "Indian"],
    ["🇷🇺", "Russian"], ["🇫🇷", "French"], ["🇰🇷", "Korean"], ["🇯🇵", "Japanese"],
  ];
  for (var k = 0; k < map.length; k++) {
    if (f.indexOf(map[k][0]) >= 0 && out.indexOf(map[k][1]) < 0 && out.length < 3) out.push(map[k][1]);
  }
  return out;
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

/* ------------------------------------------------------------------ http */

async function getHtml(url) {
  try {
    var res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" },
      redirect: "follow",
    });
    if (!res || res.status === 0 || !res.ok) return null;
    var text = await res.text();
    return text && text.length > 1000 ? text : null;
  } catch (e) {
    return null;
  }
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

// Some new titles have no IMDb id on TMDB yet. Look the id up by title.
async function imdbByTitle(meta) {
  if (!meta || !meta.title) return "";
  var q = meta.title + (meta.year ? " " + meta.year : "");
  var data = await getJson(
    "https://v3.sg.media-imdb.com/suggestion/x/" + encodeURIComponent(q) + ".json"
  );
  if (!data || !data.d || !data.d.length) return "";
  var best = "";
  for (var i = 0; i < data.d.length && i < 8; i++) {
    var item = data.d[i];
    if (!item || !item.id || String(item.id).indexOf("tt") !== 0) continue;
    var kind = String(item.q || "").toLowerCase();
    var isSeries = /series|tv mini/.test(kind);
    if (meta.tv !== isSeries) continue;
    var year = String(item.y || "");
    if (meta.year && year && year !== meta.year) continue;
    best = String(item.id);
    break;
  }
  return best;
}

/* ------------------------------------------------------ new since site */

// Torrentio returns no upload date. The site topic titles and dates give it,
// so a stream is marked NEW when the matching topic is recent.
// One mirror only: on a TV each fetch can block for up to 30 s, and the
// plugin gets 60 s in total. A long list here can make the provider time out.
var SITE_MIRRORS = ["https://www.1tamilmv.de"];

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

var STOP = { the: 1, and: 1, with: 1, for: 1, from: 1, movie: 1, www: 1, tamilmv: 1, www1tamilmv: 1 };

function tokensOf(s) {
  var parts = norm(s).split(" ");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var w = parts[i];
    if (w.length < 3 || STOP[w]) continue;
    if (out.indexOf(w) < 0) out.push(w);
  }
  return out;
}

function siteSearchUrl(domain, query) {
  return domain + "/index.php?/search/&q=" + encodeURIComponent(query) + "&quick=1&search_and_or=and&sortby=newest";
}

function parseSiteTopics(html, domain) {
  var items = [];
  var re = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  var m;
  while ((m = re.exec(html))) {
    var am = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(m[1]);
    if (!am) continue;
    var href = firstMatch(/href\s*=\s*"([^"]*)"/i, am[1]) || firstMatch(/href\s*=\s*'([^']*)'/i, am[1]);
    if (!href || href.indexOf("/forums/topic/") < 0) continue;
    var title = String(am[2])
      .replace(/<[^>]*>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
    if (!title) continue;
    var around = html.slice(m.index, m.index + 2500);
    var stamp =
      firstMatch(/<time[^>]*datetime="([^"]+)"/i, around) ||
      firstMatch(/<time[^>]*datetime='([^']+)'/i, around);
    var when = stamp ? Date.parse(stamp) : NaN;
    items.push({ title: title, date: isNaN(when) ? 0 : when, tokens: tokensOf(title) });
  }
  return items;
}

var TOPIC_CACHE = {};

async function siteTopics(meta) {
  if (!meta || !meta.title) return [];
  var query = '"' + meta.title + '"' + (meta.year ? " " + meta.year : "");
  var hit = TOPIC_CACHE[query];
  if (hit && Date.now() - hit.at < 600000) return hit.items;
  try {
    for (var i = 0; i < SITE_MIRRORS.length; i++) {
      if (budgetLeft() < 12000) return [];
      var page = await getHtml(siteSearchUrl(SITE_MIRRORS[i], query));
      if (!page) continue;
      var items = parseSiteTopics(page, SITE_MIRRORS[i]);
      if (items.length) {
        TOPIC_CACHE[query] = { at: Date.now(), items: items };
        return items;
      }
    }
  } catch (e) {
    log("site date lookup failed:", e && e.message ? e.message : String(e));
  }
  return [];
}

// Share of the release words that the topic title also has.
function topicMatch(releaseTokens, topic) {
  var shared = 0;
  for (var i = 0; i < releaseTokens.length && i < 14; i++) {
    if (topic.tokens.indexOf(releaseTokens[i]) >= 0) shared++;
  }
  return shared;
}

function isNewRelease(blend, topics, days) {
  if (!days || !topics || !topics.length) return false;
  var mine = tokensOf(blend);
  if (mine.length < 2) return false;
  var cut = Date.now() - days * 86400000;
  for (var i = 0; i < topics.length; i++) {
    if (!topics[i].date || topics[i].date < cut) continue;
    if (topicMatch(mine, topics[i]) >= 3) return true;
  }
  return false;
}

/* ----------------------------------------------------------- build stream */

function releaseOf(s) {
  var title = String((s && s.title) || "");
  var name = String((s && s.name) || "");
  var lines = title.split("\n");
  var release = lines[0] || "";
  var flags = lines.length > 1 ? lines.slice(1).join(" ") : "";
  var tags = name.indexOf("\n") >= 0 ? name.split("\n")[1] : name;
  return { release: release.trim(), flags: flags.trim(), tags: (tags || "").trim() };
}

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    START = Date.now();
    var cfg = settings();
    var maxStreams = optInt(cfg.maxStreams, 25, 5, 60);
    var newDays = optInt(cfg.newDays, 21, 0, 90);

    var meta = await tmdbMeta(tmdbId, mediaType);
    if (meta && !meta.imdb) {
      meta.imdb = await imdbByTitle(meta);
      if (meta.imdb) log("IMDb id from title lookup:", meta.imdb);
    }
    if (!meta || !meta.imdb) {
      log("no IMDb id for", tmdbId);
      return [];
    }

    var path = meta.tv
      ? "series/" + meta.imdb + ":" + (parseInt(season, 10) || 1) + ":" + (parseInt(episode, 10) || 1)
      : "movie/" + meta.imdb;
    // Start the site date lookup at the same time as the torrent lookup, so
    // the extra request does not add to the total time.
    var siteP = newDays > 0 ? siteTopics(meta) : Promise.resolve([]);

    var data = await getJson(TORRENTIO + "/stream/" + path + ".json");
    if (!data || !data.streams || !data.streams.length) {
      log("no torrents for", meta.imdb);
      return [];
    }

    var episodeText = meta.tv ? "S" + pad2(season || 1) + "E" + pad2(episode || 1) : "";
    var baseTitle = meta.title + (meta.tv ? " " + episodeText : meta.year ? " (" + meta.year + ")" : "");

    var topics = await siteP;
    if (newDays > 0 && !topics.length) log("site dates not available, no NEW marks");

    var streams = [];
    var used = {};
    for (var i = 0; i < data.streams.length && streams.length < maxStreams; i++) {
      var s = data.streams[i];
      if (!s) continue;
      if (budgetLeft() < 3000) break;

      var hash = s.infoHash ? String(s.infoHash).toLowerCase() : infoHashOf(s.url);
      if (!hash || hash.length < 32 || used[hash]) continue;
      used[hash] = true;

      var rel = releaseOf(s);
      var blend = rel.release + " " + rel.tags + " " + rel.flags;
      var hints = (s.behaviorHints && s.behaviorHints) || {};
      var fileName = String(hints.filename || "").trim();
      if (fileName) blend += " " + fileName;

      var quality = qualityOf(rel.tags + " " + rel.release) || qualityOf(rel.tags + " " + rel.release);
      if (!quality) quality = "HD";
      var source = sourceOf(blend);
      var codec = codecOf(blend);
      var audio = audioOf(blend);
      var channels = channelsOf(blend);
      var hdr = hdrOf(blend);
      var langs = languageOf(blend, rel.flags);
      var flags = extraFlagsOf(blend);
      var isNew = isNewRelease(blend, topics, newDays);
      var size = sizeOf(s.title) || sizeOf(rel.tags);
      var seeds = parseInt(firstMatch(/👤\s*(\d+)/, String(s.title || "")), 10);
      if (isNaN(seeds) || seeds < 0) seeds = 0;
      var indexer = firstMatch(/⚙️\s*([^\n]+)/, String(s.title || "")).trim();

      var titleBits = [baseTitle];
      if (isNew) titleBits.push("NEW");
      if (source) titleBits.push(source);
      if (codec) titleBits.push(codec);
      if (audio) titleBits.push(audio + (channels ? " " + channels : ""));
      if (hdr.length) titleBits.push(hdr.join(" "));
      if (flags.length) titleBits.push(flags.join(" "));
      if (langs.length) titleBits.push(langs.join(" "));
      if (size) titleBits.push(size);
      titleBits.push(seeds + " seeds");
      if (indexer) titleBits.push(indexer);

      var nameBits = ["1TamilMV", quality];
      if (isNew) nameBits.push("NEW");
      if (seeds) nameBits.push("👤 " + seeds);

      var binge = ["1tamilmv", quality, source, codec, audio, channels].filter(Boolean).join("|");

      streams.push({
        name: nameBits.join(" • "),
        title: titleBits.filter(Boolean).join(" • "),
        url: buildMagnet(hash, fileName || rel.release),
        infoHash: hash,
        fileIdx: typeof s.fileIdx === "number" ? s.fileIdx : undefined,
        quality: quality,
        size: size,
        language: langs.length ? langs.join("+") : "multi",
        provider: "1tamilmv",
        type: "torrent",
        seeders: seeds,
        sources: TRACKERS.map(function (t) {
          return "tracker:" + t;
        }),
        behaviorHints: {
          filename: fileName || (meta.title || "video") + "." + quality + ".mkv",
          bingeGroup: binge,
        },
      });
    }

    streams.sort(function (a, b) {
      return (b.seeders || 0) - (a.seeders || 0);
    });

    log("streams:", streams.length, "for", meta.imdb);
    if (streams[0]) log("sample:", streams[0].name, "|", streams[0].title);
    return streams;
  } catch (e) {
    log("error:", e && e.message);
    return [];
  }
}

/* -------------------------------------------------------------- settings */

function onSettings() {
  return [
    { type: "header", label: "1TamilMV (torrents)" },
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
    {
      type: "select",
      key: "newDays",
      label: "Mark as NEW for (days)",
      defaultValue: "21",
      options: [
        { label: "Off", value: "0" },
        { label: "7 days", value: "7" },
        { label: "14 days", value: "14" },
        { label: "21 days", value: "21" },
        { label: "30 days", value: "30" },
      ],
    },
    { type: "text", key: "tmdbKey", label: "TMDB API key (optional)", placeholder: "leave empty to use the app key" },
  ];
}

/* ---------------------------------------------------------------- export */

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
