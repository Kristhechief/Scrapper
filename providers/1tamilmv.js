"use strict";
/*
 * 1TamilMV provider for Nuvio
 *
 * Flow:
 *   1. TMDB id -> title + year
 *   2. Search 1tamilmv.de -> matching forum topics
 *   3. Read topic page -> magnet links, .torrent attachments, "DIRECT LINK" short links
 *   4. Follow the short link chain -> direct .mkv URL on the CDN
 *
 * Returns torrent streams (magnet + infoHash) and direct streams (mkv URL).
 */

var DEFAULT_DOMAIN = "https://www.1tamilmv.de";
var MIRRORS = ["https://www.1tamilmv.de", "https://www.1tamilmv.fi"];
var TMDB_FALLBACK_KEY = "439c478a771f35c05022f9feabcca01c";
var USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

var TV_BUDGET_MS = 45000;
var START = 0;

function now() {
  return Date.now();
}

function budgetLeft() {
  if (!START) START = now();
  return TV_BUDGET_MS - (now() - START);
}

function log() {
  var parts = ["[1TamilMV]"];
  for (var i = 0; i < arguments.length; i++) parts.push(arguments[i]);
  try {
    console.log(parts.join(" "));
  } catch (e) {}
}

function settings() {
  try {
    return (typeof globalThis !== "undefined" && globalThis.SCRAPER_SETTINGS) || {};
  } catch (e) {
    return {};
  }
}

function optBool(v, dflt) {
  if (v === undefined || v === null) return dflt;
  if (typeof v === "boolean") return v;
  var s = String(v).toLowerCase();
  if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
  if (s === "false" || s === "0" || s === "no" || s === "off") return false;
  return dflt;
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
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function decodeUrlPart(s) {
  if (!s) return "";
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch (e) {
    return s;
  }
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
  var key = TMDB_FALLBACK_KEY;
  try {
    if (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) {
      key = globalThis.TMDB_API_KEY;
    }
  } catch (e) {}
  if (settings().tmdbKey) key = String(settings().tmdbKey);
  var url = "https://api.themoviedb.org/3/" + path + (path.indexOf("?") >= 0 ? "&" : "?") + "api_key=" + key;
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
  var m = re.exec(s);
  return m ? m[1] : "";
}

function qualityOf(text) {
  var t = String(text || "");
  if (/2160p|\b4k\b|uhd/i.test(t)) return "4K";
  if (/1080p/i.test(t)) return "1080p";
  if (/720p/i.test(t)) return "720p";
  if (/576p/i.test(t)) return "576p";
  if (/480p/i.test(t)) return "480p";
  if (/360p/i.test(t)) return "360p";
  if (/predvd|hdts|\bcam\b/i.test(t)) return "CAM";
  return "HD";
}

function sizeOf(text) {
  var m = /(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)\b/i.exec(String(text || ""));
  if (!m) return "";
  return m[1].replace(",", ".") + " " + m[2].toUpperCase();
}

// NuvioTV sorts and filters streams by the first "<n> GB|MB" it finds in the text.
function sizeFromBytes(bytes) {
  var b = parseInt(bytes, 10);
  if (isNaN(b) || b <= 0) return "";
  if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(1) + " GB";
  if (b >= 1024 * 1024) return Math.round(b / (1024 * 1024)) + " MB";
  return Math.round(b / 1024) + " KB";
}

function langsOf(text) {
  var t = String(text || "");
  var map = [
    ["Tamil|Tam", "ta"],
    ["Telugu|Tel", "te"],
    ["Hindi|Hin", "hi"],
    ["Malayalam|Mal", "ml"],
    ["Kannada|Kan", "kn"],
    ["English|Eng", "en"],
    ["Multi", "multi"],
  ];
  var codes = [];
  for (var i = 0; i < map.length; i++) {
    var re = new RegExp("\\b(?:" + map[i][0] + ")\\b", "i");
    if (re.test(t) && codes.indexOf(map[i][1]) < 0) codes.push(map[i][1]);
  }
  return codes;
}

function langLabel(codes) {
  var names = { ta: "Tamil", te: "Telugu", hi: "Hindi", ml: "Malayalam", kn: "Kannada", en: "English", multi: "Multi" };
  var out = [];
  for (var i = 0; i < codes.length && out.length < 4; i++) out.push(names[codes[i]] || codes[i]);
  return out.join("+");
}

function fileKind(name, url) {
  var s = (name || "") + " " + (url || "");
  if (/\.mkv/i.test(s)) return "mkv";
  if (/\.m3u8/i.test(s)) return "hls";
  if (/\.mp4/i.test(s)) return "mp4";
  if (/\.avi/i.test(s)) return "avi";
  return "mkv";
}

function infoHashOf(magnet) {
  var m = /urn:btih:([a-zA-Z0-9]{32,40})/i.exec(magnet || "");
  return m ? m[1].toLowerCase() : "";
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
  return { title: title, titles: titles, year: year, tv: tv };
}

/* ---------------------------------------------------------------- search */

function searchUrl(domain, query, page) {
  var u =
    domain +
    "/index.php?/search/&q=" +
    encodeURIComponent(query) +
    "&quick=1&search_and_or=and&sortby=relevancy";
  if (page && page > 1) u += "&page=" + page;
  return u;
}

function parseSearchResults(html, domain) {
  var $ = cheerio.load(html);
  var items = [];
  $("li.ipsStreamItem").each(function (i, el) {
    var node = $(el);
    var link = node.find("h2 a");
    var href = link.attr("href");
    if (!href) return;
    var title = link.text().replace(/\s+/g, " ").trim();
    if (!title) return;
    var forum = "";
    var status = node.find("p.ipsStreamItem_status");
    if (status && typeof status.length === "number" && status.length > 0) {
      forum = status.text().replace(/\s+/g, " ").trim();
    }
    var url = unescapeHtml(href).split("&do=")[0];
    if (url.indexOf("http") !== 0) url = domain + url;
    if (url.indexOf("/forums/topic/") < 0) return;
    items.push({ title: title, url: url, forum: forum });
  });
  return items;
}

function scoreTopic(item, meta, season) {
  var t = norm(item.title);
  var titleNorm = norm(meta.title);
  if (!titleNorm) return -1;
  var alt = meta.titles || [];
  var matched = t.indexOf(titleNorm) >= 0;
  if (!matched) {
    for (var a = 0; a < alt.length; a++) {
      if (t.indexOf(norm(alt[a])) >= 0) {
        matched = true;
        break;
      }
    }
  }
  if (!matched) return -1;

  var score = 10;
  if (/video songs|music video/i.test(item.title) || /video songs/i.test(item.forum)) return -1;

  var years = String(item.title).match(/\b(19|20)\d{2}\b/g) || [];
  if (meta.year && years.length) {
    if (years.indexOf(meta.year) >= 0) score += 25;
    else {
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
    if (new RegExp("\\b" + sxx + "\\b", "i").test(t) || new RegExp("season\\s*0?" + season + "\\b", "i").test(t)) {
      score += 20;
    } else if (/complete series|season\s*\d+\s*to\s*\d+|s\d+\s*[-–]\s*s\d+/.test(t)) {
      score += 8;
    } else if (/s\d{2}/.test(t)) {
      score -= 15;
    }
    if (/\bep\s*\(?\s*\d/i.test(t) || /\be\d{2}\b/i.test(t) || /complete/i.test(t)) score += 5;
  }

  if (/\btamil\b/i.test(item.title)) score += 4;
  if (/true web-dl|bluray|web-dl/i.test(item.title)) score += 3;
  if (/predvd|hq clean|hdts/i.test(item.title)) score -= 2;
  if (/teaser|trailer|audio launch|lyric|video song|music video|\(from \"/i.test(item.title)) score -= 40;
  // Reposts under "Post & Share Here" often carry only third-party links.
  if (/post\s*&\s*share/i.test(item.forum)) score -= 8;
  if (/tamil language|telugu language|malayalam language|kannada language|hindi|hollywood/i.test(item.forum)) score += 2;
  return score;
}

async function searchTopics(domain, meta, season) {
  var title = meta.titles[0] || "";
  var queries = [];
  if (meta.year) queries.push('"' + title + '" ' + meta.year);
  queries.push('"' + title + '"');
  if (meta.year) queries.push(title + " " + meta.year);
  if (meta.titles.length > 1) queries.push('"' + meta.titles[1] + '"');

  var found = [];
  var seen = {};
  var strong = 0;
  for (var q = 0; q < queries.length; q++) {
    if (budgetLeft() < 20000) break;
    if (strong >= 3) break;
    var page = await httpGet(searchUrl(domain, queries[q], 1));
    if (!page) continue;
    var items = parseSearchResults(page.text, domain);
    for (var k = 0; k < items.length; k++) {
      var key = items[k].url.replace(/\/$/, "");
      if (seen[key]) continue;
      seen[key] = true;
      items[k].score = scoreTopic(items[k], meta, season);
      if (items[k].score > 0) {
        found.push(items[k]);
        if (items[k].score >= 30) strong++;
      }
    }
  }
  found.sort(function (a, b) {
    return b.score - a.score;
  });
  return found;
}

/* ----------------------------------------------------------------- topic */

function parseTopic(html) {
  var $ = cheerio.load(html);
  var groups = [];
  var current = null;
  var pending = { torrent: "", direct: "", label: "" };

  function newGroup(extra) {
    var g = {
      magnet: extra.magnet || "",
      torrent: extra.torrent || pending.torrent || "",
      direct: extra.direct || pending.direct || "",
      label: extra.label || pending.label || "",
    };
    pending = { torrent: "", direct: "", label: "" };
    groups.push(g);
    return g;
  }

  $("a").each(function (i, el) {
    var node = $(el);
    var href = unescapeHtml(node.attr("href") || "");
    if (!href) return;

    if (href.indexOf("magnet:?") === 0) {
      var dn = firstMatch(/[?&]dn=([^&]*)/, href);
      var name = decodeUrlPart(dn);
      var label = node.text().replace(/\s+/g, " ").trim();
      var pick = /magnet|torrent/i.test(label) ? name : label || name;
      if (name && (!pick || pick.length < 6)) pick = name;
      current = newGroup({ magnet: href, label: pick });
      return;
    }

    if (/attachment\.php/i.test(href) && /torrent/i.test(node.attr("data-fileext") || "")) {
      if (current && !current.torrent) current.torrent = href;
      else if (current && current.torrent) pending.torrent = href;
      else pending.torrent = href;
      if (!pending.label) pending.label = node.text().replace(/\s+/g, " ").trim();
      return;
    }

    if (isDirectHost(href)) {
      if (current && !current.direct) current.direct = href;
      else if (!current) pending.direct = href;
      return;
    }
  });

  // Attachment or short link with no magnet above it: keep it as its own group.
  if (pending.torrent || pending.direct) {
    groups.push({ magnet: "", torrent: pending.torrent, direct: pending.direct, label: pending.label });
    pending = { torrent: "", direct: "", label: "" };
  }

  // Drop groups with nothing usable.
  var out = [];
  for (var g = 0; g < groups.length; g++) {
    if (groups[g].magnet || groups[g].direct || groups[g].torrent) out.push(groups[g]);
  }
  return out;
}

function absoluteUrl(url, domain) {
  var s = unescapeHtml(url || "");
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.charAt(0) === "/") return domain + s;
  return domain + "/" + s;
}

var SKIP_HOST_RE = /(t\.me|telegram|facebook|twitter|x\.com|reddit|linkedin|pinterest|whatsapp|instagram|google|gstatic|fonts|youtube|invisioncommunity|ipbmafia|streamdady|postimg|imgur|1tamilmv)/i;
var SHORTENER_RE = /(cyberloom|luluvdo|lulustream|luplaylu|lplaygo|streamcash|doodstream|dood\.|streamtape|filemoon|voe\.|upstream|arolinks|manalinks|shrinkme|gplinks|za\.gl|tnlink|shortur|clk\.sh|gdflix|hubcloud|drivebot|filepress)/i;

// A short link someone posts for a download: not 1TamilMV, not social, with an id-like tail.
function isDirectHost(href) {
  if (!/^https?:\/\//i.test(href)) return false;
  if (SKIP_HOST_RE.test(href)) return false;
  if (SHORTENER_RE.test(href)) return true;
  return /\/(?:l|e|d|v|go|out|link)\/[A-Za-z0-9_-]{6,}\/?$/i.test(href);
}

/* --------------------------------------------------------------- resolve */

var DIRECT_FILE_RE = /(https?:\/\/[^\s"'<>\\]+?\.(?:mkv|mp4|m4v|webm|avi|m3u8)(?:\?[^\s"'<>\\]*)?)/i;

function findDirectFile(html, base) {
  var clean = String(html || "").replace(/\\\//g, "/");
  var m = DIRECT_FILE_RE.exec(clean);
  if (m) return unescapeHtml(m[1]);
  var rel = /["'](https?:\/\/[^"']*\/files\/[^"']+)["']/i.exec(clean);
  if (rel) return unescapeHtml(rel[1]);
  return "";
}

async function resolveDirect(url) {
  var referer = DEFAULT_DOMAIN + "/";
  var page = await httpGet(url, referer);
  if (!page) return null;

  var direct = findDirectFile(page.text);
  if (direct) return { url: direct, referer: page.url };

  // Short-link gate: page holds a second hop, usually ".../out?t=...".
  var hop = /["'](https?:\/\/(?:www\.)?cyberloom\.cloud\/out\?[^"']+)["']/i.exec(page.text);
  if (!hop) {
    hop = /["'](https?:\/\/[^"']*\/(?:out|go|redirect|link)\?[^"']{10,})["']/i.exec(page.text);
  }
  if (hop && budgetLeft() > 8000) {
    var next = await httpGet(unescapeHtml(hop[1]), page.url);
    if (next) {
      var direct2 = findDirectFile(next.text);
      if (direct2) return { url: direct2, referer: next.url };
      // DoodStream style: /pass_md5/<hash>/<token>
      var pass = /\/(pass_md5\/[^"'\s]+)/.exec(next.text);
      if (pass) {
        var token = pass[1].split("/").pop();
        var base = await httpGet("https://" + hostOf(next.url) + "/" + pass[1], next.url);
        if (base && base.text.length > 5 && base.text.length < 400) {
          var prefix = base.text.trim();
          var rnd = "";
          var chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
          for (var i = 0; i < 10; i++) rnd += chars.charAt(Math.floor(Math.random() * chars.length));
          return {
            url: prefix + rnd + "?token=" + token + "&expiry=" + now(),
            referer: next.url,
          };
        }
      }
    }
  }
  return null;
}

function hostOf(url) {
  var m = /^https?:\/\/([^\/]+)/i.exec(url || "");
  return m ? m[1] : "";
}

/* ---------------------------------------------------------------- domain */

async function pickDomain() {
  var base = DEFAULT_DOMAIN;
  var cfg = settings();
  if (cfg.domain && /^https?:\/\//.test(String(cfg.domain))) {
    return String(cfg.domain).replace(/\/+$/, "");
  }
  var page = await httpGet(base + "/");
  if (page) return base;
  for (var i = 1; i < MIRRORS.length; i++) {
    var alt = await httpGet(MIRRORS[i] + "/");
    if (alt) return MIRRORS[i];
  }
  return base;
}

/* ------------------------------------------------------------------ main */

async function getStreams(tmdbId, mediaType, season, episode) {
  START = now();
  var cfg = settings();
  var maxTopics = optInt(cfg.maxTopics, 3, 1, 6);
  var maxDirect = optInt(cfg.maxDirect, 4, 0, 12);
  var withTorrents = optBool(cfg.includeTorrents, true);
  var withDirect = optBool(cfg.resolveDirect, true);

  var maxStreams = optInt(cfg.maxStreams, 40, 5, 150);

  var meta = await tmdbMeta(tmdbId, mediaType);
  if (!meta) {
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
  log("topics:", topics.length, topics.map(function (t) { return t.score + ":" + t.title.slice(0, 40); }).join(" | "));

  var streams = [];
  var resolved = 0;
  var usedHash = {};
  var usedUrl = {};

  var fetched = 0;
  var topicsWithLinks = 0;
  for (var i = 0; i < topics.length; i++) {
    if (topicsWithLinks >= maxTopics) break;
    if (fetched >= maxTopics * 2) break;
    if (budgetLeft() < 12000) break;
    fetched++;
    var page = await httpGet(topics[i].url, domain + "/");
    if (!page) continue;
    var groups = parseTopic(page.text);
    if (!groups.length) {
      log("no links in topic:", topics[i].title.slice(0, 60));
      continue;
    }
    topicsWithLinks++;

    var magnetCount = 0;
    var resolvedHere = 0;
    var attachments = [];

    for (var g = 0; g < groups.length; g++) {
      var grp = groups[g];
      var label = grp.label || "";
      var quality = qualityOf(label);
      var size = sizeFromBytes(firstMatch(/[?&]xl=(\d+)/, grp.magnet)) || sizeOf(label);
      var langs = langsOf(label);
      var baseName = label.replace(/^www\.1tamilmv\.[a-z]+\s*-\s*/i, "").replace(/\.[a-z0-9]{2,4}$/i, "");

      if (withTorrents && grp.magnet) {
        var hash = infoHashOf(grp.magnet);
        if (hash && !usedHash[hash]) {
          usedHash[hash] = true;
          magnetCount++;
          streams.push({
            name: "1TamilMV",
            title: [quality, size, langLabel(langs)].filter(Boolean).join(" • "),
            url: grp.magnet,
            infoHash: hash,
            quality: quality,
            size: size,
            language: langs[0] || "",
            type: "torrent",
            provider: "1TamilMV",
            behaviorHints: {
              filename: baseName + ".mkv",
              bingeGroup: "1tamilmv-torrent",
            },
          });
        }
      }

      // Keep the .torrent file in reserve for topics with no magnet and no working direct link.
      if (grp.torrent) {
        attachments.push({
          url: absoluteUrl(grp.torrent, domain),
          quality: quality,
          size: size,
          langs: langs,
          name: baseName,
        });
      }

      if (withDirect && grp.direct && maxDirect > 0 && resolved < maxDirect && budgetLeft() > 10000) {
        var file = await resolveDirect(grp.direct);
        if (file && file.url && !usedUrl[file.url]) {
          usedUrl[file.url] = true;
          resolved++;
          resolvedHere++;
          var stype = fileKind(baseName, file.url);
          streams.push({
            name: "1TamilMV Direct",
            title: [quality, size, langLabel(langs)].filter(Boolean).join(" • "),
            url: file.url,
            quality: quality,
            size: size,
            language: langs[0] || "",
            type: stype,
            provider: "1TamilMV",
            headers: {
              "User-Agent": USER_AGENT,
              Referer: file.referer || domain + "/",
            },
            behaviorHints: {
              filename: (baseName || "video") + "." + stype,
              bingeGroup: "1tamilmv-direct",
            },
          });
        }
      }
    }

    // Fallback: no magnet and no direct link worked, so return the .torrent attachment.
    if (!magnetCount && !resolvedHere && attachments.length && streams.length < maxStreams) {
      for (var a = 0; a < attachments.length; a++) {
        var att = attachments[a];
        if (usedUrl[att.url]) continue;
        usedUrl[att.url] = true;
        streams.push({
          name: "1TamilMV Torrent",
          title: [att.quality, att.size, langLabel(att.langs), "torrent file"].filter(Boolean).join(" • "),
          url: att.url,
          quality: att.quality,
          size: att.size,
          language: (att.langs && att.langs[0]) || "",
          type: "torrent",
          provider: "1TamilMV",
          behaviorHints: {
            filename: (att.name || "video") + ".mkv",
            bingeGroup: "1tamilmv-torrent-file",
          },
        });
        log("torrent attachment fallback:", att.url.slice(0, 100));
      }
    }
  }

  if (withDirect) log("direct links resolved:", resolved);

  if (streams.length > maxStreams) streams = streams.slice(0, maxStreams);
  log("streams:", streams.length);
  return streams;
}

/* -------------------------------------------------------------- settings */

function onSettings() {
  return [
    { type: "header", label: "1TamilMV" },
    {
      type: "select",
      key: "domain",
      label: "Site domain",
      defaultValue: DEFAULT_DOMAIN,
      options: [
        { label: "1tamilmv.de", value: "https://www.1tamilmv.de" },
        { label: "1tamilmv.fi", value: "https://www.1tamilmv.fi" },
      ],
    },
    { type: "toggle", key: "includeTorrents", label: "Show torrent (magnet) links", defaultValue: true },
    { type: "toggle", key: "resolveDirect", label: "Show direct stream links", defaultValue: true },
    {
      type: "select",
      key: "maxDirect",
      label: "Direct links to resolve",
      defaultValue: "4",
      options: [
        { label: "2 (fastest)", value: "2" },
        { label: "4", value: "4" },
        { label: "8", value: "8" },
      ],
    },
    {
      type: "select",
      key: "maxTopics",
      label: "Topic pages to read",
      defaultValue: "3",
      options: [
        { label: "2", value: "2" },
        { label: "3", value: "3" },
        { label: "5", value: "5" },
      ],
    },
    { type: "text", key: "tmdbKey", label: "TMDB API key (optional)", placeholder: "leave empty to use the app key" },
  ];
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { getStreams: getStreams, onSettings: onSettings };
}
