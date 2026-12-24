"use strict";
/*
 * 1TamilMV Direct provider for Nuvio.
 *
 * Reads 1tamilmv.de topic pages, follows the short links and returns the
 * direct .mkv / .mp4 files. Those play in the normal Nuvio player, so this
 * provider needs no P2P engine.
 *
 * Nuvio builds its badges from name, title and behaviorHints.filename, so
 * the release tokens of the topic label (HDRip, x264, AAC, 5.1) and the file
 * size go into that text.
 *
 * Runtime rules: no require(), no Buffer, no timers, fetch only,
 * never throw, export getStreams on module.exports and globalThis.
 */

var DEFAULT_DOMAIN = "https://www.1tamilmv.de";
// The site moves to a new suffix now and then. The old ones usually redirect
// to the live one, so this list is tried in order and the final URL is used.
// Add a new address here when the site announces one.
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
var BUDGET_MS = 35000;
var START = 0;

function now() {
  return Date.now();
}

function budgetLeft() {
  if (!START) START = now();
  return BUDGET_MS - (now() - START);
}

function log() {
  var parts = ["[1TamilMV-Direct]"];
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

function optBool(v, dflt) {
  if (v === undefined || v === null) return dflt;
  if (typeof v === "boolean") return v;
  var s = String(v).toLowerCase();
  if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
  if (s === "false" || s === "0" || s === "no" || s === "off") return false;
  return dflt;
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
  try {
    var res = await fetch(url, { headers: headers, redirect: "follow" });
    if (!res || res.status === 0) return null;
    if (!res.ok) {
      log("HTTP", res.status, url);
      return null;
    }
    var text = await res.text();
    if (!text || text.length < 200) return null;
    return { text: text, url: res.url || url };
  } catch (e) {
    log("fetch error", url, e && e.message);
    return null;
  }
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

function fileKind(name, url) {
  var s = (name || "") + " " + (url || "");
  if (/\.m3u8/i.test(s)) return "hls";
  if (/\.mp4|\.avi/i.test(s)) return "mp4";
  return "mkv";
}

/* ---------------------------------------------------------------- titles */

function streamTitle(meta, mediaType, season, episode, quality, extra) {
  var t = meta && meta.title ? String(meta.title) : "1TamilMV";
  if (isTv(mediaType)) t += " S" + pad2(season || 1) + "E" + pad2(episode || 1);
  else if (meta && meta.year) t += " (" + meta.year + ")";
  var bits = [t];
  if (quality) bits.push(quality);
  for (var i = 0; i < extra.length; i++) if (extra[i]) bits.push(extra[i]);
  return bits.join(" • ");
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
  if (original && norm(original) !== norm(title)) titles.push(original);
  return { title: title || "", titles: titles, year: year, tv: tv };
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
    if (url.indexOf("http") !== 0) url = domain + (url.charAt(0) === "/" ? "" : "/") + url;
    if (url.indexOf("/forums/topic/") < 0) continue;
    var around = html.slice(m.index, m.index + 2500);
    var status = firstMatch(/class=["'][^"']*ipsStreamItem_status[^"']*["'][^>]*>([\s\S]*?)<\/p>/i, around);
    var stamp =
      firstMatch(/<time[^>]*datetime="([^"]+)"/i, around) ||
      firstMatch(/<time[^>]*datetime='([^']+)'/i, around);
    var when = stamp ? Date.parse(stamp) : NaN;
    items.push({ title: title, url: url, forum: stripTags(status), date: isNaN(when) ? 0 : when });
  }
  return items;
}

function scoreTopic(item, meta, season) {
  var t = norm(item.title);
  var titleNorm = norm(meta.title);
  if (!titleNorm) return -1;
  var matched = t.indexOf(titleNorm) >= 0;
  if (!matched) {
    for (var a = 0; a < meta.titles.length; a++) {
      if (t.indexOf(norm(meta.titles[a])) >= 0) {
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

  if (meta.tv && season) {
    var sxx = "s" + pad2(season);
    if (
      new RegExp("\\b" + sxx + "\\b", "i").test(t) ||
      new RegExp("season\\s*0?" + season + "\\b", "i").test(t)
    ) {
      score += 20;
    } else if (/complete series|season\s*\d+\s*to\s*\d+|s\d+\s*-\s*s\d+/.test(t)) {
      score += 8;
    } else if (/s\d{2}/.test(t)) {
      score -= 15;
    }
    if (/\bep\s*\(?\s*\d/i.test(t) || /\be\d{2}\b/i.test(t) || /complete/i.test(t)) score += 5;
  }

  if (/\btamil\b/i.test(item.title)) score += 4;
  if (/true web-dl|bluray|web-dl/i.test(item.title)) score += 3;
  if (/predvd|hq clean|hdts/i.test(item.title)) score -= 2;
  if (/teaser|trailer|audio launch|lyric|video song|music video/i.test(item.title)) score -= 40;
  if (/post\s*&\s*share/i.test(item.forum)) score -= 8;
  return score;
}

async function searchTopics(domain, meta, season) {
  var title = meta.titles[0] || "";
  var queries = [];
  if (meta.year) queries.push('"' + title + '" ' + meta.year);
  queries.push('"' + title + '"');
  if (meta.year) queries.push(title + " " + meta.year);

  var found = [];
  var seen = {};
  for (var q = 0; q < queries.length; q++) {
    if (budgetLeft() < 14000) break;
    if (found.length >= 6) break;
    var page = await httpGet(searchUrl(domain, queries[q]));
    if (!page) continue;
    var items = parseSearchResults(page.text, domain);
    for (var k = 0; k < items.length; k++) {
      var key = items[k].url.replace(/\/$/, "");
      if (seen[key]) continue;
      seen[key] = true;
      items[k].score = scoreTopic(items[k], meta, season);
      if (items[k].score > 0) found.push(items[k]);
    }
  }
  found.sort(function (a, b) {
    return b.score - a.score;
  });
  return found;
}

/* ----------------------------------------------------------------- topic */

var ANCHOR_RE = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;

function anchorsOf(html) {
  var out = [];
  var re = new RegExp(ANCHOR_RE.source, "gi");
  var m;
  while ((m = re.exec(html))) {
    var attrs = m[1];
    var href = firstMatch(/href\s*=\s*"([^"]*)"/i, attrs) || firstMatch(/href\s*=\s*'([^']*)'/i, attrs);
    if (!href) continue;
    out.push({ href: unescapeHtml(href), text: stripTags(m[2]), attrs: attrs });
  }
  return out;
}

var SKIP_HOST_RE =
  /(t\.me|telegram|facebook|twitter|x\.com|reddit|linkedin|pinterest|whatsapp|instagram|google|gstatic|fonts|youtube|invisioncommunity|ipbmafia|streamdady|postimg|imgur|1tamilmv)/i;
var SHORTENER_RE =
  /(cyberloom|luluvdo|lulustream|luplaylu|lplaygo|streamcash|doodstream|dood\.|streamtape|filemoon|voe\.|upstream|arolinks|manalinks|shrinkme|gplinks|za\.gl|tnlink|shortur|clk\.sh|gdflix|hubcloud|drivebot|filepress)/i;

function isDirectHost(href) {
  if (!/^https?:\/\//i.test(href)) return false;
  if (SKIP_HOST_RE.test(href)) return false;
  if (SHORTENER_RE.test(href)) return true;
  return /\/(?:l|e|d|v|go|out|link)\/[A-Za-z0-9_-]{6,}\/?$/i.test(href);
}

function parseTopic(html) {
  var found = [];
  var anchors = anchorsOf(html);
  for (var i = 0; i < anchors.length; i++) {
    var a = anchors[i];
    if (!a.href || !isDirectHost(a.href)) continue;
    var prev = i > 0 ? anchors[i - 1] : null;
    var label = (prev && prev.text) || a.text || "";
    if (/^(download|watch|click here|here)$/i.test(label)) {
      var before = i > 1 ? anchors[i - 2] : null;
      if (before && before.text) label = before.text;
    }
    found.push({ direct: a.href, label: label });
  }
  return found;
}

/* --------------------------------------------------------------- resolve */

var DIRECT_FILE_RE = /(https?:\/\/[^\s"'<>\\]+?\.(?:mkv|mp4|m4v|webm|avi|m3u8)(?:\?[^\s"'<>\\]*)?)/i;

function findDirectFile(html) {
  var clean = String(html || "").replace(/\\\//g, "/");
  var m = DIRECT_FILE_RE.exec(clean);
  if (m) return unescapeHtml(m[1]);
  var rel = /["'](https?:\/\/[^"']*\/files\/[^"']+)["']/i.exec(clean);
  if (rel) return unescapeHtml(rel[1]);
  return "";
}

function hostOf(url) {
  var m = /^https?:\/\/([^\/]+)/i.exec(url || "");
  return m ? m[1] : "";
}

function fileNameOf(url) {
  var path = String(url || "").split("?")[0].split("#")[0];
  var parts = path.split("/");
  var last = parts[parts.length - 1] || "";
  last = decodeUrlPart(last).replace(/[_+]+/g, " ").replace(/\s+/g, " ").trim();
  return last;
}

function sizeFromBytes(bytes) {
  var b = parseInt(bytes, 10);
  if (isNaN(b) || b <= 0) return "";
  if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  if (b >= 1024 * 1024) return Math.round(b / (1024 * 1024)) + " MB";
  return Math.round(b / 1024) + " KB";
}

async function headSize(url, referer) {
  try {
    var res = await fetch(url, {
      method: "HEAD",
      headers: { "User-Agent": USER_AGENT, Referer: referer || "" },
      redirect: "follow",
    });
    if (!res || !res.headers || typeof res.headers.get !== "function") return "";
    return sizeFromBytes(res.headers.get("content-length"));
  } catch (e) {
    return "";
  }
}

async function resolveDirect(url, domain) {
  var referer = domain + "/";
  var page = await httpGet(url, referer);
  if (!page) return null;

  var direct = findDirectFile(page.text);
  if (direct) return { url: direct, referer: page.url };

  var hop = /["'](https?:\/\/(?:www\.)?cyberloom\.cloud\/out\?[^"']+)["']/i.exec(page.text);
  if (!hop) hop = /["'](https?:\/\/[^"']*\/(?:out|go|redirect|link)\?[^"']{10,})["']/i.exec(page.text);
  if (!hop) return null;
  if (budgetLeft() < 8000) return null;

  var next = await httpGet(unescapeHtml(hop[1]), page.url);
  if (!next) return null;

  var direct2 = findDirectFile(next.text);
  if (direct2) return { url: direct2, referer: next.url };

  // DoodStream style: /pass_md5/<hash>/<token>
  var pass = /\/(pass_md5\/[^"'\s]+)/.exec(next.text);
  if (!pass) return null;
  var token = pass[1].split("/").pop();
  var base = await httpGet("https://" + hostOf(next.url) + "/" + pass[1], next.url);
  if (!base || !base.text || base.text.length > 400) return null;
  var prefix = base.text.trim();
  var rnd = "";
  var chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  for (var i = 0; i < 10; i++) rnd += chars.charAt(Math.floor(Math.random() * chars.length));
  return { url: prefix + rnd + "?token=" + token + "&expiry=" + now(), referer: next.url };
}

/* ---------------------------------------------------------------- domain */

function originOf(url) {
  var m = /^https?:\/\/[^\/]+/i.exec(String(url || ""));
  return m ? m[0].replace(/\/+$/, "") : "";
}

function looksLikeForum(html) {
  var t = String(html || "");
  if (t.length < 5000) return false;
  if (/\/forums\//i.test(t)) return true;
  return /ipsLayout|ipsType_|invisioncommunity/i.test(t);
}

async function tryDomain(url) {
  if (!/^https?:\/\//.test(url)) return "";
  var page = await httpGet(url.replace(/\/+$/, "") + "/");
  if (!page) return "";
  if (!looksLikeForum(page.text)) {
    log("not the forum:", url);
    return "";
  }
  // Use the address the site finally landed on, after any redirect.
  return originOf(page.url) || url.replace(/\/+$/, "");
}

async function pickDomain() {
  var cfg = settings();
  var tried = {};
  var list = [];
  if (cfg.domain && /^https?:\/\//.test(String(cfg.domain))) list.push(String(cfg.domain));
  for (var m = 0; m < MIRRORS.length; m++) list.push(MIRRORS[m]);

  for (var i = 0; i < list.length && i < 6; i++) {
    var base = list[i].replace(/\/+$/, "");
    if (tried[base]) continue;
    tried[base] = true;
    if (budgetLeft() < 15000) break;
    var found = await tryDomain(base);
    if (found) {
      if (found.replace(/\/+$/, "") !== base) log("domain moved:", base, "->", found);
      return found;
    }
  }
  if (cfg.domain && /^https?:\/\//.test(String(cfg.domain))) return String(cfg.domain).replace(/\/+$/, "");
  return DEFAULT_DOMAIN;
}

/* ------------------------------------------------------------------ main */

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    START = now();
    var cfg = settings();
    var maxTopics = optInt(cfg.maxTopics, 3, 1, 6);
    var maxDirect = optInt(cfg.maxDirect, 4, 1, 12);
    var maxStreams = optInt(cfg.maxStreams, 40, 5, 100);

    var meta = await tmdbMeta(tmdbId, mediaType);
    if (!meta || !meta.title) {
      log("no TMDB metadata, nothing to search");
      return [];
    }
    log("title:", meta.title, meta.year, isTv(mediaType) ? "tv" : "movie");

    var domain = await pickDomain();
    var topics = await searchTopics(domain, meta, season);
    if (!topics.length) {
      log("no matching topic");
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

    var streams = [];
    var usedUrl = {};
    var resolved = 0;
    var fetched = 0;
    var topicsWithLinks = 0;

    for (var i = 0; i < topics.length; i++) {
      if (topicsWithLinks >= maxTopics) break;
      if (fetched >= maxTopics * 2) break;
      if (budgetLeft() < 12000) break;
      fetched++;
      var page = await httpGet(topics[i].url, domain + "/");
      if (!page) continue;
      var links = parseTopic(page.text);
      if (!links.length) {
        log("no direct link in topic:", topics[i].title.slice(0, 60));
        continue;
      }
      topicsWithLinks++;

      for (var g = 0; g < links.length && resolved < maxDirect; g++) {
        if (budgetLeft() < 12000) break;
        var label = links[g].label || topics[i].title;
        var file = await resolveDirect(links[g].direct, domain);
        if (!file || !file.url || usedUrl[file.url]) continue;
        usedUrl[file.url] = true;
        resolved++;

        // The real release words live in the file name of the CDN link.
        var releaseName = fileNameOf(file.url).replace(/^www\.1tamilmv\.[a-z]+\s*-\s*/i, "");
        var blend = label + " " + releaseName + " " + links[g].direct + " " + topics[i].title;
        var quality = qualityOf(releaseName) || qualityOf(blend) || "HD";
        var extra = [];
        var source = sourceOf(blend);
        var codec = codecOf(blend);
        var audio = audioOf(blend);
        var channels = channelsOf(blend);
        var hdr = hdrOf(blend);
        var flags = extraFlagsOf(blend);
        var langs = languageOf(blend);
        var stype = fileKind(releaseName, file.url);
        var fileName = releaseName;
        if (!fileName || fileName.length < 3) fileName = meta.title || "1tamilmv";
        if (!new RegExp("\\." + stype + "$", "i").test(fileName)) fileName += "." + stype;
        var size = sizeOf(blend);
        if (!size && budgetLeft() > 9000) size = await headSize(file.url, file.referer || domain + "/");

        if (source) extra.push(source);
        if (codec) extra.push(codec);
        if (audio) extra.push(audio + (channels ? " " + channels : ""));
        if (hdr.length) extra.push(hdr.join(" "));
        if (flags.length) extra.push(flags.join(" "));
        if (langs.length) extra.push(langs.join(" "));
        if (size) extra.push(size);

        // Nuvio keeps only name, title, quality, size and language from a
        // plugin stream: it drops description and behaviorHints. So the badge
        // words go in the first line of `name`, which Nuvio always shows and
        // reads, and again in `title`.
        var dHeadBits = ["1TamilMV Direct " + quality];
        if (source) dHeadBits.push(source);
        if (size) dHeadBits.push(size);
        if (codec) dHeadBits.push(codec);
        if (audio) dHeadBits.push(audio + (channels ? " " + channels : ""));
        else if (channels) dHeadBits.push(channels);
        if (hdr.length) dHeadBits.push(hdr.join(" "));
        if (flags.length) dHeadBits.push(flags.join(" "));
        dHeadBits.push("DDL");
        var dNameBits = [dHeadBits.join(" • ")];
        dNameBits.push(fileName);
        var dPlainTitle = fileName + (size ? " - " + size : "");
        var dDesc = [fileName];
        var dTokenLine = [
          source,
          codec,
          audio ? audio + (channels ? " " + channels : "") : channels,
          hdr.join(" "),
          flags.join(" "),
        ].filter(Boolean).join(" | ");
        if (dTokenLine) dDesc.push(dTokenLine);
        dDesc.push(langs.length ? langs.join(" | ") : "Multi");
        dDesc.push(hostOf(file.url) + " | DDL");

        streams.push({
          name: dNameBits.join("\n"),
          title: dPlainTitle,
          description: dDesc.join("\n"),
          url: file.url,
          quality: quality,
          size: size,
          language: langs.length ? langs.join("+") : "multi",
          provider: "1tamilmv-direct",
          type: stype,
          headers: {
            "User-Agent": USER_AGENT,
            Referer: file.referer || domain + "/",
          },
          behaviorHints: {
            filename: fileName,
            bingeGroup: ["1tamilmv-direct", quality, source, codec, audio, channels].filter(Boolean).join("|"),
          },
        });
      }
    }

    if (streams.length > maxStreams) streams = streams.slice(0, maxStreams);
    log("direct links resolved:", resolved, "streams:", streams.length);
    return streams;
  } catch (e) {
    log("error:", e && e.message);
    return [];
  }
}

/* -------------------------------------------------------------- settings */

function onSettings() {
  return [
    { type: "header", label: "1TamilMV Direct" },
    {
      type: "select",
      key: "domain",
      label: "Site domain (auto if it fails)",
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
      key: "maxDirect",
      label: "Direct links to resolve",
      defaultValue: "4",
      options: [
        { label: "1 (fastest)", value: "1" },
        { label: "2", value: "2" },
        { label: "4", value: "4" },
        { label: "8 (slow)", value: "8" },
      ],
    },
    {
      type: "select",
      key: "maxTopics",
      label: "Topic pages to read",
      defaultValue: "3",
      options: [
        { label: "1 (fastest)", value: "1" },
        { label: "2", value: "2" },
        { label: "3", value: "3" },
        { label: "5 (slow)", value: "5" },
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
