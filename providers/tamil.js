"use strict";
/*
 * Tamil provider for Nuvio.
 *
 * Reads only 1tamilmv.de. It searches the site, opens the matching topic
 * pages and returns the magnet links that the site itself posts. The site
 * writes one magnet for each quality, so this provider gives 2160p, 1080p,
 * 720p and smaller files as separate stream cards.
 *
 * Nuvio builds its badges from name, title and behaviorHints.filename, so the
 * release tokens (WEB-DL, x264, AAC, 5.1, HDR) and the size go into that text.
 *
 * Runtime rules: no require(), no Buffer, no timers, fetch only,
 * never throw, export getStreams on module.exports and globalThis.
 */

var DEFAULT_DOMAIN = "https://www.1tamilmv.de";
// The site moves to a new suffix now and then. The old ones usually redirect
// to the live one, so this list is tried in order and the final URL is used.
var MIRRORS = [
  "https://www.1tamilmv.de",
  "https://www.1tamilmv.fr",
  "https://www.1tamilmv.ing",
  "https://www.1tamilmv.fi",
  "https://www.1tamilmv.xyz",
  "https://www.1tamilmv.us",
  "https://www.1tamilmv.vip",
  "https://www.1tamilmv.tv",
];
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
// The Nuvio plugin runtime stops a scraper after 60 seconds, so this budget
// stays under it and still leaves time for the mirror sites.
var BUDGET_MS = 45000;
var START = 0;
var FAILS = 0;
var PAGES_OK = 0;

function now() {
  return Date.now();
}

function budgetLeft() {
  if (!START) START = now();
  return BUDGET_MS - (now() - START);
}

function log() {
  var parts = ["[Tamil]"];
  for (var i = 0; i < arguments.length; i++) parts.push(arguments[i]);
  try {
    console.log(parts.join(" "));
  } catch (e) {}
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

/* ------------------------------------------------------------------ http */

function unescapeHtml(s) {
  if (!s) return "";
  return String(s)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/gi, "/")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function decodeUrlPart(s) {
  if (!s) return "";
  try {
    return decodeURIComponent(String(s).replace(/\+/g, " "));
  } catch (e) {
    return String(s);
  }
}

function stripTags(s) {
  return unescapeHtml(String(s || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

async function httpGet(url, referer) {
  var headers = {
    "User-Agent": USER_AGENT,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  };
  if (referer) headers.Referer = referer;
  var opts = { headers: headers, redirect: "follow" };
  // A site that never answers would hold the whole provider open. The signal
  // ends that request, when the runtime has it.
  try {
    if (typeof AbortSignal !== "undefined" && AbortSignal && AbortSignal.timeout) {
      opts.signal = AbortSignal.timeout(20000);
    }
  } catch (e) {}
  var t0 = now();
  try {
    var res = await fetch(url, opts);
    if (now() - t0 > 3000) log("slow page", now() - t0, "ms", url.slice(0, 120));
    if (!res || res.status === 0) return null;
    if (!res.ok) {
      FAILS++;
      log("HTTP", res.status, url);
      return null;
    }
    var text = await res.text();
    if (!text || text.length < 200) return null;
    return { text: text, url: res.url || url };
  } catch (e) {
    FAILS++;
    log("fetch error", url, e && e.message);
    return null;
  }
}

// Some players read only the info hash and drop a link that carries extra
// hash fields. So the magnet is built again here from the hash alone.
function buildMagnet(hash, name, trackers, bytes) {
  var url = "magnet:?xt=urn:btih:" + hash + "&dn=" + encodeURIComponent(String(name || "video"));
  if (bytes) url += "&xl=" + parseInt(bytes, 10);
  var list = trackers && trackers.length ? trackers : TRACKERS;
  for (var i = 0; i < list.length && i < 10; i++) url += "&tr=" + encodeURIComponent(list[i]);
  return url;
}

async function tmdbJson(path) {
  var key = "";
  try {
    if (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) key = String(globalThis.TMDB_API_KEY);
  } catch (e) {}
  if (!key && settings().tmdbKey) key = String(settings().tmdbKey);
  if (!key) key = TMDB_FALLBACK_KEY;
  var url =
    "https://api.themoviedb.org/3/" + path + (path.indexOf("?") >= 0 ? "&" : "?") + "api_key=" + key;
  var page = await httpGet(url);
  if (!page) return null;
  try {
    return JSON.parse(page.text);
  } catch (e) {
    return null;
  }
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

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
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

function sourceOf(t) {
  var s = String(t || "");
  if (/remux/i.test(s)) return "Remux";
  if (/blu-?ray|bdrip|brrip/i.test(s)) return "BluRay";
  if (/web-?dl|webdl/i.test(s)) return "WEB-DL";
  if (/web-?rip/i.test(s)) return "WEBRip";
  if (/hdrip|hdtc|predvd|hq\s*clean/i.test(s)) return "HDRip";
  if (/dvdrip/i.test(s)) return "DVDRip";
  if (/hdtv/i.test(s)) return "HDTV";
  if (/\bhdts\b/i.test(s)) return "HDTS";
  if (/\bcam\b/i.test(s)) return "CAM";
  return "";
}

function codecOf(t) {
  var s = String(t || "");
  if (/\bav1\b/i.test(s)) return "AV1";
  if (/x265|h\.?265|hevc/i.test(s)) return /x265/i.test(s) ? "x265 HEVC" : "HEVC";
  if (/x264|h\.?264|avc/i.test(s)) return /x264/i.test(s) ? "x264 AVC" : "AVC";
  if (/xvid/i.test(s)) return "XviD";
  return "";
}

function audioOf(t) {
  var s = String(t || "");
  if (/atmos/i.test(s)) return "Atmos";
  if (/truehd/i.test(s)) return "TrueHD";
  if (/dts-?hd\s*ma|dts-?x/i.test(s)) return "DTS-HD MA";
  if (/\bdts\b/i.test(s)) return "DTS";
  if (/dd\+|e-?ac-?3/i.test(s)) return "DD+";
  if (/\bdd\b|\bac-?3\b/i.test(s)) return "DD";
  if (/\baac\b/i.test(s)) return "AAC";
  if (/flac/i.test(s)) return "FLAC";
  if (/opus/i.test(s)) return "OPUS";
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

function languageOf(text) {
  var t = String(text || "");
  var out = [];
  for (var i = 0; i < LANG_WORDS.length; i++) {
    if (LANG_WORDS[i][0].test(t) && out.indexOf(LANG_WORDS[i][1]) < 0) out.push(LANG_WORDS[i][1]);
  }
  if (/\bmulti\b|\bdual\s*audio\b/i.test(t) && out.indexOf("Multi") < 0) out.push("Multi");
  return out;
}

function sizeOf(text) {
  var m = /(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)\b/i.exec(String(text || ""));
  if (!m) return "";
  return m[1].replace(",", ".") + " " + m[2].toUpperCase();
}

function sizeFromBytes(bytes) {
  var b = parseInt(bytes, 10);
  if (isNaN(b) || b <= 0) return "";
  if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  if (b >= 1024 * 1024) return Math.round(b / (1024 * 1024)) + " MB";
  return Math.round(b / 1024) + " KB";
}

/* ------------------------------------------------------------------ tmdb */

async function tmdbMeta(tmdbId, mediaType) {
  var id = cleanId(tmdbId);
  var tv = isTv(mediaType);
  if (!id || !/^\d+$/.test(id)) {
    log("non numeric id, skip TMDB lookup:", tmdbId);
    return null;
  }
  var data = await tmdbJson((tv ? "tv/" : "movie/") + id + "?language=en-US");
  if (!data) {
    log("TMDB lookup failed for", id);
    return null;
  }
  var title = tv ? data.name || data.original_name : data.title || data.original_title;
  var original = tv ? data.original_name : data.original_title;
  var date = tv ? data.first_air_date : data.release_date;
  var year = date ? String(date).slice(0, 4) : "";
  var titles = [];
  if (title) titles.push(title);
  if (original && norm(original) && norm(original) !== norm(title)) titles.push(original);
  return { title: title || "", titles: titles, year: year, tv: tv };
}

// The site often uses a TV show's other name ("Shin-Chan" instead of
// "Crayon Shin-chan"). TMDB keeps those names, so they become extra searches.
async function tmdbAliases(tmdbId) {
  var id = cleanId(tmdbId);
  if (!id || !/^\d+$/.test(id)) return [];
  var data = await tmdbJson("tv/" + id + "/alternative_titles");
  if (!data || !data.results || !data.results.length) return [];
  var out = [];
  for (var i = 0; i < data.results.length && out.length < 4; i++) {
    var t = String(data.results[i].title || "").replace(/\s*\(\d{4}\)\s*$/, "").trim();
    if (!t || !/[a-z]/i.test(t)) continue;
    var n = norm(t);
    if (out.indexOf(n) >= 0) continue;
    out.push(n);
  }
  return out;
}

/* ---------------------------------------------------------------- search */

function searchUrl(domain, query) {
  return (
    domain +
    "/index.php?/search/&q=" +
    encodeURIComponent(query) +
    "&quick=1&search_and_or=and&sortby=relevancy"
  );
}

function parseSearchResults(html, domain) {
  var items = [];
  var re = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  var m;
  while ((m = re.exec(html))) {
    var inner = m[1];
    var am = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(inner);
    if (!am) continue;
    var attrs = am[1];
    var href = unescapeHtml(
      firstMatch(/href\s*=\s*"([^"]*)"/i, attrs) || firstMatch(/href\s*=\s*'([^']*)'/i, attrs)
    );
    if (!href) continue;
    var title = stripTags(am[2]);
    if (!title) continue;
    var url = href.split("&do=")[0];
    // The site answers a topic URL without the last slash with a slow
    // redirect, so the slash goes on here.
    if (url.charAt(url.length - 1) !== "/") url += "/";
    if (url.indexOf("http") !== 0) url = domain + (url.charAt(0) === "/" ? "" : "/") + url;
    if (url.indexOf("/forums/topic/") < 0) continue;
    items.push({ title: title, url: url });
  }
  return items;
}

// Season and episode numbers written in a topic title, for example
// "Shinchan Season - 16 - Episode 902" or "The Crystal Cuckoo S01 EP (01-06)".
function numbersOf(title) {
  var t = String(title || "");
  var out = { seasons: [], episodes: [], range: false };
  var m = /\bs(\d{1,2})\s*e?p?\s*(\d{1,4})\b/i.exec(t);
  if (m) {
    out.seasons.push(parseInt(m[1], 10));
    out.episodes.push(parseInt(m[2], 10));
  }
  m = /\bseason\s*[-–]?\s*(\d{1,2})\b/i.exec(t);
  if (m) out.seasons.push(parseInt(m[1], 10));
  m = /\bepisode\s*[-–]?\s*(\d{1,4})\b/i.exec(t);
  if (m) out.episodes.push(parseInt(m[1], 10));
  m = /\bep\s*\(?\s*(\d{1,3})\s*[-–]\s*(\d{1,3})\s*\)?/i.exec(t);
  if (m) {
    out.range = true;
    out.episodes.push(parseInt(m[1], 10));
    out.episodes.push(parseInt(m[2], 10));
  }
  m = /\bep\s*\(?\s*(\d{1,3})\b/i.exec(t);
  if (m) out.episodes.push(parseInt(m[1], 10));
  return out;
}

function scoreTopic(item, meta, season, episode) {
  var t = norm(item.title);
  var titleNorm = norm(meta.title);
  if (!titleNorm) return -1;
  var matched = t.indexOf(titleNorm) >= 0;
  if (!matched) {
    for (var a = 0; a < meta.titles.length; a++) {
      var other = norm(meta.titles[a]);
      // A name with no Latin letters becomes an empty string, and an empty
      // string sits inside every title. Those names are skipped.
      if (other.length < 3) continue;
      if (t.indexOf(other) >= 0) {
        matched = true;
        break;
      }
    }
  }
  if (!matched) {
    // The site writes some names together ("Shinchan" for "Shin Chan"), so
    // the check also runs without spaces in the names.
    var compact = t.replace(/ /g, "");
    var aliases = meta.aliasNorms || [];
    for (var b = 0; b < aliases.length; b++) {
      if (!aliases[b] || aliases[b].length < 4) continue;
      if (t.indexOf(aliases[b]) >= 0 || compact.indexOf(aliases[b].replace(/ /g, "")) >= 0) {
        matched = true;
        break;
      }
    }
  }
  if (!matched) return -1;
  if (/video songs|music video/i.test(item.title)) return -1;

  var score = 10;
  var years = String(item.title).match(/\b(19|20)\d{2}\b/g) || [];
  if (meta.year && years.length) {
    if (years.indexOf(meta.year) >= 0) {
      score += 25;
    } else {
      var diff = 99;
      for (var y = 0; y < years.length; y++) {
        var d = Math.abs(parseInt(years[y], 10) - parseInt(meta.year, 10));
        if (d < diff) diff = d;
      }
      if (diff > 1) return -1;
      score += 5;
    }
  } else if (meta.year) {
    score += 2;
  }

  if (meta.tv) {
    // The site has its own season and episode numbers, and they can differ
    // from TMDB. So an exact match wins, but a near match stays in the list.
    var nums = numbersOf(item.title);
    var wantSeason = parseInt(season, 10) || 1;
    var wantEpisode = parseInt(episode, 10) || 1;
    var seasonOk = nums.seasons.indexOf(wantSeason) >= 0;
    var episodeOk =
      nums.episodes.indexOf(wantEpisode) >= 0 ||
      (nums.range && nums.episodes[0] <= wantEpisode && nums.episodes[1] >= wantEpisode);
    if (seasonOk && episodeOk) score += 45;
    else if (seasonOk) score += 18;
    else if (nums.seasons.length || nums.episodes.length) score += 2;
    else score += 8;
  }

  if (/\btamil\b/i.test(item.title)) score += 4;
  if (/true web-dl|bluray|web-dl/i.test(item.title)) score += 3;
  if (/predvd|hq clean|hdts/i.test(item.title)) score -= 2;
  if (/teaser|trailer|audio launch|lyric|video song|music video/i.test(item.title)) score -= 40;
  return score;
}

// The app stops a provider that is too slow, so the searches go out together
// in small groups instead of one after the other.
async function searchTopics(domain, meta, season, episode) {
  var title = meta.titles[0] || "";
  var queries = [];
  queries.push(title);
  if (meta.year) queries.push(title + " " + meta.year);
  for (var a = 0; a < meta.aliasQueries.length; a++) queries.push(meta.aliasQueries[a]);
  if (meta.tv) {
    var wantSeason = parseInt(season, 10) || 1;
    queries.push(title + " season " + wantSeason);
    for (var c = 0; c < meta.aliasQueries.length && c < 2; c++) {
      queries.push(meta.aliasQueries[c].replace(/ /g, "") + " season " + wantSeason);
    }
  }

  var found = [];
  var seen = {};
  // One wave of searches. The app drops a provider that answers too late.
  var waveQueries = queries.slice(0, 8);
  if (budgetLeft() > 4000) {
    var pages = await Promise.all(
      waveQueries.map(function (qq) {
        return httpGet(searchUrl(domain, qq));
      })
    );
    for (var p = 0; p < pages.length; p++) {
      if (!pages[p]) continue;
      PAGES_OK++;
      var items = parseSearchResults(pages[p].text, domain);
      for (var k = 0; k < items.length; k++) {
        var key = items[k].url.replace(/\/$/, "");
        if (seen[key]) continue;
        seen[key] = true;
        items[k].score = scoreTopic(items[k], meta, season, episode);
        if (items[k].score > 0) found.push(items[k]);
      }
    }
  }
  found.sort(function (a, b) {
    return b.score - a.score;
  });
  return found;
}

/* ---------------------------------------------------------------- magnets */

// Every size on the site is a magnet link in the topic page. The link holds
// the file name (dn), the size in bytes (xl) and the trackers (tr).
function parseMagnets(html) {
  var out = [];
  var re = /href\s*=\s*(?:"(magnet:[^"]*)"|'(magnet:[^']*)')/gi;
  var m;
  while ((m = re.exec(html))) {
    var raw = unescapeHtml(m[1] || m[2] || "");
    var qs = raw.indexOf("?") >= 0 ? raw.slice(raw.indexOf("?") + 1) : "";
    var parts = qs.split("&");
    var hash = "";
    var name = "";
    var bytes = "";
    var trackers = [];
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf("=");
      if (eq < 0) continue;
      var key = parts[i].slice(0, eq);
      var val = parts[i].slice(eq + 1);
      if (key === "xt" && !hash && /^urn:btih:/i.test(val)) hash = val.slice(9).toLowerCase();
      else if (key === "dn" && !name) name = decodeUrlPart(val);
      else if (key === "xl" && !bytes) bytes = val;
      else if (key === "tr") trackers.push(decodeUrlPart(val));
    }
    if (!hash || hash.length < 32) continue;
    if (!name) name = "1tamilmv." + hash.slice(0, 8);
    out.push({ url: raw, hash: hash, name: name.replace(/\s+/g, " ").trim(), bytes: bytes, trackers: trackers });
  }
  return out;
}

function cleanFileName(name) {
  return String(name || "")
    .replace(/^www\.1tamilmv\.[a-z]+\s*-\s*/i, "")
    .replace(/^www\.1tamilmv\.[a-z]+\s*-\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/* ------------------------------------------------------------------ main */

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    START = now();
    FAILS = 0;
    PAGES_OK = 0;
    // The app may send the request as one object instead of four values.
    if (tmdbId && typeof tmdbId === "object") {
      var req = tmdbId;
      tmdbId = req.tmdbId || req.id || req.tmdb_id || req.imdbId || "";
      mediaType = req.mediaType || req.type || req.media_type || mediaType;
      season = req.season !== undefined ? req.season : season;
      episode = req.episode !== undefined ? req.episode : episode;
    }
    log("call:", String(tmdbId), String(mediaType), "s=" + String(season), "e=" + String(episode));
    var cfg = settings();
    var maxTopics = optInt(cfg.maxTopics, 8, 1, 12);
    var maxStreams = optInt(cfg.maxStreams, 40, 5, 100);

    var meta = await tmdbMeta(tmdbId, mediaType);
    if (!meta || !meta.title) {
      log("no TMDB metadata, nothing to search");
      return [];
    }
    if (meta.tv) {
      meta.aliasNorms = await tmdbAliases(tmdbId);
      meta.aliasQueries = meta.aliasNorms.slice(0, 2);
    }
    meta.aliasQueries = meta.aliasQueries || [];
    meta.aliasNorms = meta.aliasNorms || [];
    log("title:", meta.title, meta.year, meta.tv ? "tv" : "movie", meta.aliasNorms.length ? "aliases: " + meta.aliasNorms.join(", ") : "");

    var domain = String(cfg.domain || DEFAULT_DOMAIN).replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(domain)) domain = DEFAULT_DOMAIN;

    var topics = await searchTopics(domain, meta, season, episode);
    // A blocked domain gives no page at all. The other suffixes are tried in
    // that case, because most of them redirect to the live site.
    if (!topics.length && !PAGES_OK) {
      log("the site gave no page on", domain, FAILS, "errors - trying other mirrors");
      for (var md = 0; md < MIRRORS.length; md++) {
        if (MIRRORS[md] === domain) continue;
        if (budgetLeft() < 6000) break;
        var otherTopics = await searchTopics(MIRRORS[md], meta, season, episode);
        if (otherTopics.length) {
          domain = MIRRORS[md];
          topics = otherTopics;
          break;
        }
      }
    }
    if (!topics.length) {
      log("no matching topic on", domain);
      return [];
    }
    log(
      "topics:",
      topics.length,
      topics
        .map(function (t) {
          return t.score + ":" + t.title.slice(0, 40);
        })
        .join(" | ")
    );

    var episodeText = meta.tv ? "S" + pad2(parseInt(season, 10) || 1) + "E" + pad2(parseInt(episode, 10) || 1) : "";
    var baseTitle = meta.title + (meta.tv ? " " + episodeText : meta.year ? " (" + meta.year + ")" : "");

    var streams = [];
    var usedHash = {};
    var topicsWithMagnets = 0;
    var finished = false;
    var release = null;
    var early = new Promise(function (res) {
      release = res;
    });

    // Some posts carry only GDrive links and no magnet. So every topic page is
    // read, and the answer goes back as soon as enough magnets are found.
    function takePage(page, topicTitle) {
      if (finished || !page) return;
      var magnets = parseMagnets(page.text);
      if (!magnets.length) {
        log("no magnet in topic:", topicTitle.slice(0, 60));
        return;
      }
      topicsWithMagnets++;

      for (var g = 0; g < magnets.length && streams.length < maxStreams; g++) {
        var mg = magnets[g];
        if (usedHash[mg.hash]) continue;
        usedHash[mg.hash] = true;

        var fileName = cleanFileName(mg.name) || baseTitle;
        // The file name is the strongest source of badge words. The topic
        // title only fills the gaps, because it often names every quality.
        var blend = fileName + " " + topicTitle;
        // A small file name often has no resolution. The topic title then
        // names every quality, so it only helps when it names one.
        var topicHeights = topicTitle.match(/\b(?:2160|1440|1080|720|576|480|360)p\b/gi) || [];
        var oneHeight = "";
        if (topicHeights.length) {
          oneHeight = topicHeights[0].toLowerCase();
          for (var h = 1; h < topicHeights.length; h++) {
            if (topicHeights[h].toLowerCase() !== oneHeight) {
              oneHeight = "";
              break;
            }
          }
        }
        var quality = qualityOf(fileName) || oneHeight || "HD";
        var source = sourceOf(fileName) || sourceOf(blend);
        var codec = codecOf(fileName) || codecOf(blend);
        var audio = audioOf(fileName) || audioOf(blend);
        var channels = channelsOf(fileName) || channelsOf(blend);
        var hdr = hdrOf(fileName).length ? hdrOf(fileName) : hdrOf(blend);
        var flags = extraFlagsOf(fileName).length ? extraFlagsOf(fileName) : extraFlagsOf(blend);
        var langs = languageOf(blend);
        var size = sizeFromBytes(mg.bytes) || sizeOf(fileName) || sizeOf(blend);

        var headBits = ["Tamil " + quality];
        if (source) headBits.push(source);
        if (size) headBits.push(size);
        if (codec) headBits.push(codec);
        if (audio) headBits.push(audio + (channels ? " " + channels : ""));
        else if (channels) headBits.push(channels);
        if (hdr.length) headBits.push(hdr.join(" "));
        if (flags.length) headBits.push(flags.join(" "));

        var nameBits = [headBits.join(" • ")];
        nameBits.push(fileName);

        var titleBits = [fileName];
        if (size) titleBits.push(size);
        else if (baseTitle) titleBits.push(baseTitle);

        var descLines = [fileName];
        var tokenLine = [
          source,
          codec,
          audio ? audio + (channels ? " " + channels : "") : channels,
          hdr.join(" "),
          flags.join(" "),
        ]
          .filter(Boolean)
          .join(" | ");
        if (tokenLine) descLines.push(tokenLine);
        descLines.push(langs.length ? langs.join(" | ") : "Multi");
        descLines.push("1tamilmv.de | magnet");

        streams.push({
          name: nameBits.join("\n"),
          title: titleBits.join(" - "),
          description: descLines.join("\n"),
          url: buildMagnet(mg.hash, fileName, mg.trackers, mg.bytes),
          infoHash: mg.hash,
          quality: quality,
          size: size,
          language: langs.length ? langs.join("+") : "multi",
          provider: "tamil",
          type: "torrent",
          sources: (mg.trackers.length ? mg.trackers : TRACKERS).map(function (t) {
            return "tracker:" + t;
          }),
          behaviorHints: {
            filename: fileName,
            bingeGroup: ["tamil", quality, source, codec, audio, channels].filter(Boolean).join("|"),
          },
        });
      }

      if (streams.length >= maxStreams || topicsWithMagnets >= 4) {
        finished = true;
        if (release) release();
      }
    }

    var wave = topics.slice(0, maxTopics);
    log("opening", wave.length, "topic pages");
    var jobs = wave.map(function (t) {
      return httpGet(t.url, domain + "/").then(function (page) {
        takePage(page, t.title);
      });
    });
    var allPages = Promise.all(jobs).then(
      function () {},
      function () {}
    );
    await Promise.race([early, allPages]);
    finished = true;

    streams.sort(function (a, b) {
      var order = { "2160p": 5, "1440p": 4, "1080p": 3, "720p": 2, "576p": 1, "480p": 1, "360p": 0 };
      var qa = order[a.quality] !== undefined ? order[a.quality] : 2;
      var qb = order[b.quality] !== undefined ? order[b.quality] : 2;
      if (qb !== qa) return qb - qa;
      return 0;
    });

    log("streams:", streams.length, "from", domain, "for", meta.title, "in", now() - START, "ms");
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
    { type: "header", label: "Tamil (1tamilmv.de magnets)" },
    {
      type: "select",
      key: "domain",
      label: "Site domain",
      defaultValue: DEFAULT_DOMAIN,
      options: [
        { label: "1tamilmv.de", value: "https://www.1tamilmv.de" },
        { label: "1tamilmv.fr", value: "https://www.1tamilmv.fr" },
        { label: "1tamilmv.ing", value: "https://www.1tamilmv.ing" },
        { label: "1tamilmv.fi", value: "https://www.1tamilmv.fi" },
        { label: "1tamilmv.xyz", value: "https://www.1tamilmv.xyz" },
      ],
    },
    {
      type: "select",
      key: "maxTopics",
      label: "Topic pages to read",
      defaultValue: "8",
      options: [
        { label: "4", value: "4" },
        { label: "8", value: "8" },
        { label: "12 (slower)", value: "12" },
      ],
    },
    {
      type: "select",
      key: "maxStreams",
      label: "Maximum results",
      defaultValue: "40",
      options: [
        { label: "10", value: "10" },
        { label: "25", value: "25" },
        { label: "40", value: "40" },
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
