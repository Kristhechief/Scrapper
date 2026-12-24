"use strict";
/*
 * AnimeWorld provider for Nuvio: watchanimeworld.one
 *
 * The site is a WordPress anime catalog (Hindi, Tamil, Telugu, English and
 * Japanese audio). This provider reads it and returns the HLS or MP4 links
 * that the site's own players serve, so Nuvio's normal player can play them.
 *
 * Season and episode numbers:
 *   The site numbers episodes in its own way: "1x150" on one long season
 *   where the catalog (TMDB and others) has many seasons. This provider
 *   keeps the site numbering in the stream text and maps the request to it:
 *     1. use the site season and episode when both exist;
 *     2. else count episodes, the way a viewer counts them, across the site
 *        seasons and take that position (absolute numbering).
 *
 * Flow:
 *   TMDB title -> site search -> series page -> season episode list
 *   -> episode page -> #options-* iframes -> playable URL
 *
 * Runtime rules: no require(), no Buffer, no timers, fetch only,
 * never throw, export getStreams on module.exports and globalThis.
 */

var DEFAULT_DOMAIN = "https://watchanimeworld.ro";
// The site moves its address now and then, and it has two themes:
//   .ro  the new theme (episode links /slug-season-1-episode-2/, nekomux player)
//   .one the old theme (/series/slug/, zephyr and abyss players)
// .top redirects to .one. All are tried; the first one that answers is used.
var MIRRORS = [
  "https://watchanimeworld.ro",
  "https://watchanimeworld.one",
  "https://watchanimeworld.top",
  "https://watchanimeworld.net",
];
var TMDB_FALLBACK_KEY = "439c478a771f35c05022f9feabcca01c";
var USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
var DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var BUDGET_MS = 45000;
var START = 0;

function now() {
  return Date.now();
}

function budgetLeft() {
  if (!START) START = now();
  return BUDGET_MS - (now() - START);
}

function log() {
  var parts = ["[AnimeWorld]"];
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

/* ------------------------------------------------------------------ text */

function unescapeHtml(s) {
  if (!s) return "";
  return String(s)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&#8211;/g, "-")
    .replace(/&#x2F;/gi, "/")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function stripTags(s) {
  return unescapeHtml(String(s || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function firstMatch(re, s) {
  var m = re.exec(String(s || ""));
  return m ? m[1] : "";
}

function pad2(n) {
  n = String(n);
  return n.length < 2 ? "0" + n : n;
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

function originOf(url) {
  var m = /^https?:\/\/[^\/]+/i.exec(String(url || ""));
  return m ? m[0] : "";
}

function absoluteUrl(href, base) {
  var h = unescapeHtml(String(href || "").trim());
  if (!h) return "";
  if (/^https?:\/\//i.test(h)) return h;
  if (h.indexOf("//") === 0) return "https:" + h;
  var origin = originOf(base);
  if (h.charAt(0) === "/") return origin + h;
  return origin + "/" + h;
}

/* ---------------------------------------------------------------- base64 */

var B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// The TV runtime has no atob in some builds, so decode here.
function b64decode(s) {
  var src = String(s || "").replace(/[^A-Za-z0-9+/=]/g, "");
  var out = "";
  var buf = 0;
  var bits = 0;
  for (var i = 0; i < src.length; i++) {
    var c = src.charAt(i);
    if (c === "=") break;
    var v = B64_CHARS.indexOf(c);
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buf >> bits) & 0xff);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ http */

async function httpGet(url, referer) {
  var headers = {
    "User-Agent": DESKTOP_UA,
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

async function httpPost(url, body, extraHeaders) {
  var headers = {
    "User-Agent": DESKTOP_UA,
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
  };
  for (var k in extraHeaders || {}) if (extraHeaders[k]) headers[k] = extraHeaders[k];
  try {
    var res = await fetch(url, { method: "POST", headers: headers, body: body, redirect: "follow" });
    if (!res || res.status === 0) return null;
    if (!res.ok) {
      log("HTTP POST", res.status, url);
      return null;
    }
    var text = await res.text();
    if (!text) return null;
    return { text: text, url: res.url || url };
  } catch (e) {
    log("post error", url, e && e.message);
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
    "?language=en-US&append_to_response=alternative_titles&api_key=" +
    tmdbKey();
  var page = await httpGet(url);
  if (!page) return null;
  var data = null;
  try {
    data = JSON.parse(page.text);
  } catch (e) {
    return null;
  }
  if (!data) return null;
  var title = tv ? data.name || data.original_name : data.title || data.original_title;
  var original = tv ? data.original_name : data.original_title;
  var date = tv ? data.first_air_date : data.release_date;
  var year = date ? String(date).slice(0, 4) : "";
  var titles = [];
  if (title) titles.push(title);
  if (original && norm(original) !== norm(title)) titles.push(original);
  var alt = data.alternative_titles || {};
  var list = alt.titles || alt.results || [];
  for (var i = 0; i < list.length && titles.length < 9; i++) {
    var t = list[i] && (list[i].title || list[i].name);
    if (t && titles.indexOf(t) < 0) titles.push(t);
  }
  var seasonCounts = {};
  var seasons = data.seasons || [];
  for (var s = 0; s < seasons.length; s++) {
    var sn = parseInt(seasons[s].season_number, 10);
    if (isNaN(sn) || sn <= 0) continue;
    seasonCounts[sn] = parseInt(seasons[s].episode_count, 10) || 0;
  }
  return { title: title || "", titles: titles, year: year, tv: tv, seasonCounts: seasonCounts };
}

/* ---------------------------------------------------------------- domain */

function looksLikeSite(html) {
  var t = String(html || "");
  if (t.length < 3000) return false;
  if (/wp-content|wp-admin|watchanimeworld/i.test(t)) return true;
  return /entry-title|lnk-blk|eplister|itemprop="url"/i.test(t);
}

async function pickDomain() {
  var cfg = settings();
  var list = [];
  if (cfg.domain && /^https?:\/\//i.test(String(cfg.domain))) list.push(String(cfg.domain));
  for (var i = 0; i < MIRRORS.length; i++) list.push(MIRRORS[i]);

  var tried = {};
  for (var j = 0; j < list.length && j < 4; j++) {
    var base = list[j].replace(/\/+$/, "");
    if (tried[base]) continue;
    tried[base] = true;
    if (budgetLeft() < 20000) break;
    var page = await httpGet(base + "/");
    if (page && looksLikeSite(page.text)) {
      var found = originOf(page.url) || base;
      if (found !== base) log("domain moved:", base, "->", found);
      return found;
    }
  }
  if (cfg.domain && /^https?:\/\//i.test(String(cfg.domain))) return String(cfg.domain).replace(/\/+$/, "");
  return DEFAULT_DOMAIN;
}

/* ---------------------------------------------------------------- search */

function parseCards(html, domain) {
  var out = [];
  var parts = String(html || "").split(/<article\b/i);
  for (var i = 1; i < parts.length && out.length < 80; i++) {
    var chunk = parts[i].slice(0, 4000);
    var href =
      firstMatch(/<a\b[^>]*href="([^"]+)"[^>]*class="[^"]*lnk-blk/i, chunk) ||
      firstMatch(/<a\b[^>]*class="[^"]*lnk-blk[^"]*"[^>]*href="([^"]+)"/i, chunk) ||
      firstMatch(/<a\b[^>]*href="([^"]+)"[^>]*itemprop="url"/i, chunk) ||
      firstMatch(/<a\b[^>]*itemprop="url"[^>]*href="([^"]+)"/i, chunk) ||
      firstMatch(/<a\b[^>]*href="([^"]*\/(?:series|movies)\/[^"]+)"/i, chunk);
    if (!href) continue;
    var url = absoluteUrl(href, domain).split("#")[0];
    // Old theme: /series/slug/ or /movies/slug/. New theme: /slug/.
    var oldShape = /\/(series|movies)\//i.test(url);
    var newShape = /^https?:\/\/[^\/]+\/[^\/?#]+\/?$/i.test(url);
    if (!oldShape && !newShape) continue;
    var title =
      stripTags(firstMatch(/<h2\b[^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i, chunk)) ||
      stripTags(firstMatch(/<h2\b[^>]*itemprop="headline"[^>]*>([\s\S]*?)<\/h2>/i, chunk)) ||
      stripTags(firstMatch(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i, chunk)) ||
      unescapeHtml(firstMatch(/<a\b[^>]*title="([^"]+)"/i, chunk)) ||
      stripTags(firstMatch(/<img\b[^>]*alt="([^"]*)"/i, chunk));
    if (!title) continue;
    var kind = /\/movies\//i.test(url) ? "movie" : "series";
    var typez = firstMatch(/class="typez\s+([A-Za-z]+)"/i, chunk);
    if (typez && /movie|ova|special|ona|music/i.test(typez)) kind = "movie";
    else if (typez) kind = "series";
    out.push({ title: title.replace(/^Image\s+/i, "").trim(), url: url, kind: kind });
  }
  return out;
}

function yearOf(text) {
  var m = /\b(19|20)\d{2}\b/.exec(String(text || ""));
  return m ? m[0] : "";
}

function scoreCard(card, meta, wantMovie) {
  var t = norm(card.title);
  var titleNorm = norm(meta.title);
  if (!t || !titleNorm) return -1;

  var best = -1;
  var names = [titleNorm];
  for (var i = 0; i < meta.titles.length; i++) names.push(norm(meta.titles[i]));
  for (var n = 0; n < names.length; n++) {
    var name = names[n];
    if (!name) continue;
    var s = -1;
    if (t === name) s = 60;
    else if (t.indexOf(name) === 0) s = 45;
    else if (t.indexOf(name) >= 0) s = 35;
    else if (name.indexOf(t) === 0 && t.length > 6) s = 25;
    else {
      // Long titles differ in small ways ("Crayon Shinchan the Movie: ..."
      // against "Shinchan: ..."), so compare the useful words only.
      var stop = { the: 1, of: 1, and: 1, in: 1, on: 1, to: 1, a: 1, an: 1, for: 1, with: 1, movie: 1 };
      var want = name.split(" ");
      var words = [];
      for (var w = 0; w < want.length; w++) {
        if (want[w].length > 2 && !stop[want[w]] && words.indexOf(want[w]) < 0) words.push(want[w]);
      }
      if (words.length) {
        var hit = 0;
        for (var h = 0; h < words.length; h++) if (t.indexOf(words[h]) >= 0) hit++;
        if (hit && hit / words.length >= 0.6) s = 15 + Math.round((hit / words.length) * 10);
      }
    }
    // "Shinchan" for "Crayon Shin-chan": compare with the spaces removed.
    var ts = t.replace(/ /g, "");
    var ns = name.replace(/ /g, "");
    if (ts.length >= 5 && ns.length >= 5) {
      if (ts === ns && 58 > s) s = 58;
      else if ((ns.indexOf(ts) >= 0 || ts.indexOf(ns) >= 0) && 38 > s) s = 38;
    }
    if (s > best) best = s;
  }
  if (best < 0) return -1;

  if (wantMovie) {
    if (card.kind === "movie") best += 10;
    else best -= 8;
  } else {
    if (card.kind === "series") best += 10;
    else best -= 8;
  }

  var year = yearOf(card.title);
  if (year && meta.year) {
    if (year === meta.year) best += 8;
    else if (Math.abs(parseInt(year, 10) - parseInt(meta.year, 10)) > 1) best -= 10;
  }
  return best;
}

async function searchSite(domain, meta, wantMovie) {
  // Search the English names first: the site uses its own short titles
  // ("Shinchan" where TMDB says "Crayon Shin-chan").
  var queries = [];
  var plain = [];
  var other = [];
  var seenTitle = {};
  for (var i = 0; i < meta.titles.length; i++) {
    var t = String(meta.titles[i] || "").trim();
    var key = norm(t);
    if (!t || seenTitle[key]) continue;
    seenTitle[key] = true;
    if (/^[\x20-\x7E]+$/.test(t)) plain.push(t);
    else other.push(t);
  }
  queries = plain.concat(other).slice(0, 4);
  // The site search needs every word, so also try the short forms:
  // "Pursuit of the Balls of Darkness" for a long movie title.
  var base = queries.slice(0, 3);
  for (var b = 0; b < base.length && queries.length < 9; b++) {
    var parts = String(base[b]).split(":");
    if (parts.length > 1) {
      var tail = parts[parts.length - 1].trim();
      if (tail && queries.indexOf(tail) < 0) queries.push(tail);
    }
    var words = String(base[b]).split(/\s+/);
    if (words.length > 4) {
      var short = words.slice(-3).join(" ");
      if (short && queries.indexOf(short) < 0) queries.push(short);
    }
  }
  if (!queries.length && meta.title) queries.push(meta.title);

  var found = [];
  var seen = {};
  for (var q = 0; q < queries.length; q++) {
    if (budgetLeft() < 28000) break;
    if (q > 0 && found.length && found[0].score >= 35) break;
    if (found.length >= 8) break;
    var page = await httpGet(domain + "/?s=" + encodeURIComponent(queries[q]), domain + "/");
    if (!page) continue;
    var cards = parseCards(page.text, domain);
    log("search:", queries[q], "->", cards.length, "cards");
    for (var k = 0; k < cards.length; k++) {
      if (seen[cards[k].url]) continue;
      seen[cards[k].url] = true;
      cards[k].score = scoreCard(cards[k], meta, wantMovie);
      if (cards[k].score > 0) found.push(cards[k]);
    }
    if (found.length) break;
  }
  found.sort(function (a, b) {
    return b.score - a.score;
  });
  return found;
}

/* -------------------------------------------------------------- series */

function parseSeasons(html) {
  var out = [];
  var seen = {};
  var re = /<a\b([^>]*)>/gi;
  var m;
  while ((m = re.exec(String(html || "")))) {
    var attrs = m[1];
    if (attrs.indexOf("data-season") < 0) continue;
    var season = parseInt(firstMatch(/data-season\s*=\s*["'](\d+)["']/i, attrs), 10);
    if (isNaN(season)) continue;
    var post = firstMatch(/data-post\s*=\s*["'](\d+)["']/i, attrs);
    if (seen[season]) continue;
    seen[season] = true;
    out.push({ season: season, post: post });
  }
  out.sort(function (a, b) {
    return a.season - b.season;
  });
  return out;
}

function parseEpisodes(html, domain) {
  var out = [];
  var seen = {};
  var re = /<article\b[^>]*class="[^"]*episodes[^"]*"[^>]*>([\s\S]*?)<\/article>/gi;
  var m;
  while ((m = re.exec(String(html || "")))) {
    var chunk = m[1];
    var num = firstMatch(/class="[^"]*num-epi[^"]*"[^>]*>([\s\S]*?)<\//i, chunk);
    var pair = /(\d+)\s*x\s*(\d+)/.exec(String(num || "").replace(/<[^>]*>/g, " "));
    var href =
      firstMatch(/<a\b[^>]*href="([^"]+)"[^>]*class="[^"]*lnk-blk/i, chunk) ||
      firstMatch(/<a\b[^>]*class="[^"]*lnk-blk[^"]*"[^>]*href="([^"]+)"/i, chunk);
    if (!href) continue;
    var url = absoluteUrl(href, domain).split("#")[0];
    if (!url || seen[url]) continue;
    seen[url] = true;
    var title = stripTags(firstMatch(/<h2\b[^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i, chunk));
    out.push({
      season: pair ? parseInt(pair[1], 10) : 0,
      episode: pair ? parseInt(pair[2], 10) : 0,
      url: url,
      title: title,
    });
  }
  out.sort(function (a, b) {
    return a.season - b.season || a.episode - b.episode;
  });
  return out;
}

function currentSeason(html) {
  var m = /class="[^"]*\bn_s\b[^"]*"[^>]*>(\d+)</i.exec(String(html || ""));
  return m ? parseInt(m[1], 10) : 0;
}

async function seasonEpisodes(domain, seriesUrl, season, post) {
  if (!post) return [];
  var body =
    "action=action_select_season&post=" + encodeURIComponent(post) + "&season=" + encodeURIComponent(season);
  var res = await httpPost(domain + "/wp-admin/admin-ajax.php", body, {
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "X-Requested-With": "XMLHttpRequest",
    Referer: seriesUrl,
    Origin: domain,
  });
  if (!res) return [];
  var html = res.text;
  try {
    var json = JSON.parse(html);
    var inner = json && (json.data || json.html || json.episodes);
    html = typeof inner === "string" ? inner : "";
  } catch (e) {}
  return parseEpisodes(html, domain);
}

/*
 * Map a catalog season/episode to the site's own numbering.
 * Absolute numbering = count every episode of the earlier catalog seasons,
 * then take that position in the site's list, oldest season first.
 */
function absoluteTarget(meta, season, episode) {
  var total = 0;
  for (var s = 1; s < season; s++) total += (meta.seasonCounts && meta.seasonCounts[s]) || 0;
  return total + episode;
}

async function pickEpisode(domain, seriesUrl, html, meta, season, episode) {
  var seasons = parseSeasons(html);
  var shown = currentSeason(html);
  var inline = parseEpisodes(html, domain);

  var i;
  for (i = 0; i < inline.length; i++) {
    if (inline[i].season === season && inline[i].episode === episode) return inline[i];
  }

  if (!seasons.length) {
    // One list only: the site keeps every episode on one page.
    for (i = 0; i < inline.length; i++) if (inline[i].episode === episode) return inline[i];
    var target0 = absoluteTarget(meta, season, episode);
    if (inline.length >= target0 && target0 > 0) return inline[target0 - 1];
    return null;
  }

  var target = absoluteTarget(meta, season, episode);
  var all = [];
  for (i = 0; i < seasons.length && i < 12; i++) {
    if (budgetLeft() < 14000) break;
    var siteSeason = seasons[i];
    var eps = siteSeason.season === shown && inline.length ? inline : await seasonEpisodes(domain, seriesUrl, siteSeason.season, siteSeason.post);
    if (!eps.length) continue;
    for (var e = 0; e < eps.length; e++) {
      if (eps[e].season === season && eps[e].episode === episode) return eps[e];
      all.push(eps[e]);
    }
    if (all.length >= target && target > 0) return all[target - 1];
  }

  if (all.length >= target && target > 0) return all[target - 1];
  for (i = 0; i < all.length; i++) if (all[i].episode === episode) return all[i];
  return null;
}

/* ------------------------------------------------------- new site theme */

// The new theme keeps every episode of every season on one series page,
// already numbered the site's own way (for example 15x1 for Shinchan).
function isNewTheme(html) {
  var t = String(html || "");
  return /class="[^"]*\beplister\b|id="pembed"|nekomux/i.test(t);
}

function parseNewEpisodes(html, domain) {
  var out = [];
  var seen = {};
  var block = /<div class="eplister"[\s\S]*?<\/ul>/i.exec(String(html || ""));
  var src = block ? block[0] : String(html || "");
  var re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{0,500}?)<\/a>/gi;
  var m;
  while ((m = re.exec(src))) {
    var url = absoluteUrl(m[1], domain).split("#")[0];
    if (!url || seen[url]) continue;
    var inner = m[2];
    var pair = /(\d+)\s*x\s*(\d+)/.exec(String(firstMatch(/<div class="epl-num">([\s\S]*?)<\/div>/i, inner) || stripTags(inner)));
    var season = pair ? parseInt(pair[1], 10) : 0;
    var episode = pair ? parseInt(pair[2], 10) : 0;
    if (!pair) {
      var sM = /-season-(\d+)-episode-(\d+)/i.exec(url);
      var eM = /-episode-(\d+)/i.exec(url);
      if (sM) {
        season = parseInt(sM[1], 10);
        episode = parseInt(sM[2], 10);
      } else if (eM) {
        season = 1;
        episode = parseInt(eM[1], 10);
      }
    }
    if (!episode) continue;
    seen[url] = true;
    out.push({
      season: season,
      episode: episode,
      url: url,
      title: stripTags(firstMatch(/<div class="epl-title">([\s\S]*?)<\/div>/i, inner)),
    });
  }
  out.sort(function (a, b) {
    return a.season - b.season || a.episode - b.episode;
  });
  return out;
}

function pickNewEpisode(eps, season, episode, meta) {
  if (!eps || !eps.length) return null;
  var i;
  for (i = 0; i < eps.length; i++) if (eps[i].season === season && eps[i].episode === episode) return eps[i];
  var target = absoluteTarget(meta, season, episode);
  if (target > 0 && eps.length >= target) return eps[target - 1];
  for (i = 0; i < eps.length; i++) if (eps[i].episode === episode) return eps[i];
  return null;
}

/* --------------------------------------------------------------- players */

function playerEntries(html, base) {
  var out = [];
  var seen = {};
  var blockRe = /<div\b[^>]*id="options-\d+"[^>]*>([\s\S]*?)<\/div>/gi;
  var m;
  while ((m = blockRe.exec(String(html || "")))) {
    var chunk = m[1];
    var iframeRe = /<iframe\b([^>]*)>/gi;
    var f;
    while ((f = iframeRe.exec(chunk))) {
      var attrs = f[1];
      var src = firstMatch(/data-src="([^"]+)"/i, attrs) || firstMatch(/src="([^"]+)"/i, attrs);
      if (!src) continue;
      var url = absoluteUrl(src, base);
      if (!url || seen[url]) continue;
      seen[url] = true;
      out.push(url);
    }
  }
  return out;
}

// The site puts its language list in a base64 blob:
//   /api/player1.php?data=W3sibGFuZ3VhZ2UiOiJIaW5kaSIsImxpbmsi...
function parseLanguageBlob(url) {
  var data = firstMatch(/[?&]data=([^&]+)/, url);
  if (!data) return [];
  var text = "";
  try {
    text = b64decode(decodeURIComponent(data));
  } catch (e) {
    text = "";
  }
  if (!text) return [];
  var list = null;
  try {
    list = JSON.parse(text);
  } catch (e) {
    return [];
  }
  if (!list || !list.length) return [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i] || {};
    var link = item.link || item.url || "";
    if (!link) continue;
    out.push({ language: String(item.language || item.lang || "").trim(), link: String(link).trim() });
  }
  return out;
}

function findPlayable(html) {
  var m = /(https?:\\?\/\\?\/[^\s"'<>\\]+?\.m3u8[^\s"'<>\\]*)/i.exec(String(html || ""));
  if (m) return unescapeHtml(m[1]).replace(/\\\//g, "/");
  var j = /["'](?:file|source|src|url)["']\s*:\s*["'](https?:[^"']+\.(?:m3u8|mp4)[^"']*)["']/i.exec(String(html || ""));
  if (j) return unescapeHtml(j[1]).replace(/\\\//g, "/");
  return "";
}

async function zephyrResolve(playerUrl, pageUrl) {
  var id = firstMatch(/\/video\/([A-Za-z0-9_-]+)/i, playerUrl) || String(playerUrl).split("/").filter(Boolean).pop();
  if (!id) return "";
  var origin = originOf(playerUrl);
  var body = "hash=" + encodeURIComponent(id) + "&r=" + encodeURIComponent(origin);
  var res = await httpPost(origin + "/player/index.php?data=" + encodeURIComponent(id) + "&do=getVideo", body, {
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "X-Requested-With": "XMLHttpRequest",
    Origin: origin,
    Referer: playerUrl || pageUrl,
  });
  if (!res) return "";
  var url = "";
  try {
    var json = JSON.parse(res.text);
    url = (json && (json.securedLink || json.videoSource || json.file || json.url)) || "";
  } catch (e) {
    url = findPlayable(res.text);
  }
  return url ? String(url) : "";
}

async function abyssResolve(playerUrl) {
  var page = await httpGet(playerUrl, "https://watchanimeworld.one/");
  if (!page) return "";
  var cfg = firstMatch(/var\s+CONFIG\s*=\s*(\{[\s\S]*?\});/, page.text);
  if (!cfg) return "";
  var langs = {};
  try {
    var conf = JSON.parse(cfg);
    langs = conf.ready || {};
  } catch (e) {
    return "";
  }
  var slugs = [];
  for (var code in langs) if (langs[code]) slugs.push(String(langs[code]));
  if (!slugs.length) return "";

  for (var i = 0; i < slugs.length && i < 3; i++) {
    if (budgetLeft() < 9000) break;
    var sub = await httpGet("https://player.abyssplayer.com/" + slugs[i], playerUrl);
    if (!sub) continue;
    var blob = firstMatch(/const\s+datas\s*=\s*["']([A-Za-z0-9+/=]+)["']/, sub.text);
    if (!blob) continue;
    var dec = await httpPost("https://enc-dec.app/api/dec-abyss", JSON.stringify({ data: blob }), {
      "Content-Type": "application/json",
      Referer: "https://enc-dec.app/",
      "User-Agent": DESKTOP_UA,
    });
    if (!dec) continue;
    var payload = null;
    try {
      payload = JSON.parse(dec.text);
    } catch (e) {
      continue;
    }
    var sources = payload && (payload.result && payload.result.sources ? payload.result.sources : payload.sources);
    if (!sources || !sources.length) continue;
    for (var s = 0; s < sources.length; s++) {
      var src = sources[s] || {};
      if (src.url && src.status !== false) return String(src.url);
    }
  }
  return "";
}

/* ---------------------------------------------- new theme player handles */

function audioLanguages(master) {
  var out = [];
  var seen = {};
  var re = /NAME="([^"]+)"[\s\S]{0,90}?LANGUAGE="([A-Za-z-]+)"/gi;
  var m;
  while ((m = re.exec(String(master || "")))) {
    var name = m[1];
    if (!name || seen[name]) continue;
    seen[name] = true;
    out.push(name);
  }
  return out;
}

function masterQuality(master) {
  var best = 0;
  var re = /RESOLUTION=\d+x(\d+)/gi;
  var m;
  while ((m = re.exec(String(master || "")))) {
    var h = parseInt(m[1], 10) || 0;
    if (h > best) best = h;
  }
  if (!best) return "";
  if (best >= 2000) return "2160p";
  if (best >= 1000) return "1080p";
  if (best >= 700) return "720p";
  if (best >= 400) return "480p";
  return best + "p";
}

// player.nekomux.com/episode/<id> hands out one HLS master with every audio.
async function nekomuxResolve(playerUrl, pageUrl) {
  var id = firstMatch(/\/episode\/(\d+)/, playerUrl);
  if (!id) return null;
  var origin = originOf(playerUrl) || "https://player.nekomux.com";
  var res = await httpGet(origin + "/episode/" + id + "/source", pageUrl);
  if (!res) return null;
  var data = null;
  try {
    data = JSON.parse(res.text);
  } catch (e) {
    return null;
  }
  if (!data || !data.url || data.ok === false) return null;
  var url = String(data.url).replace(/\\\//g, "/");
  var out = { url: url, kind: /\.m3u8/i.test(url) ? "hls" : "mp4", languages: [], quality: "" };
  if (out.kind === "hls") {
    var master = await httpGet(url, origin + "/");
    if (master) {
      out.languages = audioLanguages(master.text);
      out.quality = masterQuality(master.text);
    }
  }
  return out;
}

// Abyss keeps its list in a base64 blob that enc-dec.app decrypts.
async function abyssDatasSources(blob) {
  var dec = await httpPost("https://enc-dec.app/api/dec-abyss", JSON.stringify({ data: blob }), {
    "Content-Type": "application/json",
    Referer: "https://enc-dec.app/",
    "User-Agent": DESKTOP_UA,
  });
  if (!dec) return "";
  var payload = null;
  try {
    payload = JSON.parse(dec.text);
  } catch (e) {
    return "";
  }
  if (!payload) return "";
  var sources = (payload.result && payload.result.sources) || payload.sources || [];
  for (var i = 0; i < sources.length; i++) {
    var src = sources[i] || {};
    if (src.url && src.status !== false) return String(src.url).replace(/\\\//g, "/");
  }
  return "";
}

async function abyssPlayerResolve(playerUrl, pageUrl) {
  var page = await httpGet(playerUrl, pageUrl);
  if (!page) return null;
  var blob = firstMatch(/const\s+datas\s*=\s*["']([A-Za-z0-9+/=\\]{20,})["']/, page.text);
  if (blob) {
    var url = await abyssDatasSources(blob);
    if (url) return { url: url, kind: /\.m3u8/i.test(url) ? "hls" : "mp4", languages: [], quality: qualityOf(url) };
  }
  var cfg = firstMatch(/var\s+CONFIG\s*=\s*(\{[\s\S]*?\});/, page.text);
  if (cfg) {
    var conf = null;
    try {
      conf = JSON.parse(cfg);
    } catch (e) {
      conf = null;
    }
    var ready = (conf && conf.ready) || {};
    for (var code in ready) {
      if (!ready[code]) continue;
      var sub = await httpGet("https://player.abyssplayer.com/" + encodeURIComponent(String(ready[code])), playerUrl);
      if (!sub) continue;
      var inner = firstMatch(/const\s+datas\s*=\s*["']([A-Za-z0-9+/=\\]{20,})["']/, sub.text);
      if (!inner) continue;
      var got = await abyssDatasSources(inner);
      if (got) return { url: got, kind: /\.m3u8/i.test(got) ? "hls" : "mp4", languages: [], quality: qualityOf(got) };
    }
  }
  return null;
}

// /wp-content/plugins/zephyrix-proxy-player/abyss-multilang.php?data=<json>
// holds one entry per language, each with its own short player code.
async function multilangStreams(url, pageUrl) {
  var data = firstMatch(/[?&]data=([^&]+)/, url);
  if (!data) return [];
  var text = "";
  try {
    text = b64decode(decodeURIComponent(data));
  } catch (e) {
    text = "";
  }
  var list = null;
  try {
    list = JSON.parse(text);
  } catch (e) {
    return [];
  }
  if (!list || !list.length) return [];
  var out = [];
  for (var i = 0; i < list.length && i < 3; i++) {
    if (budgetLeft() < 14000) break;
    var item = list[i] || {};
    var link = String(item.link || item.url || "");
    if (!link) continue;
    var player = /^https?:/i.test(link) ? link : "https://player.abyssplayer.com/" + encodeURIComponent(link);
    var got = await abyssPlayerResolve(player, pageUrl);
    if (!got) continue;
    got.language = String(item.language || item.lang || "");
    out.push(got);
  }
  return out;
}

function newPlayerUrls(html, pageUrl) {
  var out = [];
  var seen = {};
  function add(raw) {
    if (!raw) return;
    var url = absoluteUrl(raw, pageUrl);
    if (!url || seen[url]) return;
    seen[url] = true;
    out.push(url);
  }
  add(firstMatch(/<div id="pembed"[\s\S]{0,800}?<iframe\b[^>]*src="([^"]+)"/i, html));
  var iframeRe = /<iframe\b([^>]*)>/gi;
  var f;
  while ((f = iframeRe.exec(String(html || "")))) {
    add(firstMatch(/data-src="([^"]+)"/i, f[1]) || firstMatch(/src="([^"]+)"/i, f[1]));
  }
  var optRe = /<option\b[^>]*value="([A-Za-z0-9+/=]{20,})"/gi;
  var o;
  while ((o = optRe.exec(String(html || "")))) {
    var decoded = "";
    try {
      decoded = b64decode(o[1]);
    } catch (e) {
      decoded = "";
    }
    if (decoded) add(firstMatch(/<iframe\b[^>]*src="([^"]+)"/i, decoded));
  }
  return out;
}

async function resolveNewPlayer(url, pageUrl) {
  if (/nekomux/i.test(url)) {
    var neko = await nekomuxResolve(url, pageUrl);
    if (neko) return [neko];
  }
  if (/\/wp-json\/zpp\/v1\/play/i.test(url)) {
    // Site-hosted player for the older movies: it asks for the playlist here.
    var hid = firstMatch(/[?&]id=([A-Za-z0-9]+)/, url);
    if (hid) {
      var hlsUrl = originOf(url) + "/wp-json/zpp/v1/hls?id=" + hid;
      var master = await httpGet(hlsUrl, pageUrl);
      if (master && /#EXTM3U/i.test(master.text)) {
        return [{ url: hlsUrl, kind: "hls", languages: audioLanguages(master.text), quality: masterQuality(master.text) }];
      }
    }
  }
  if (/abyss-multilang\.php/i.test(url)) {
    var many = await multilangStreams(url, pageUrl);
    if (many.length) return many;
  }
  if (/abyssplayer\.com/i.test(url)) {
    var one = await abyssPlayerResolve(url, pageUrl);
    if (one) return [one];
  }
  var old = await resolveLink(url, pageUrl);
  if (old) return [old];
  return [];
}

async function streamsFromNewPage(html, pageUrl, label, siteTag, meta, domain, limit) {
  var urls = newPlayerUrls(html, pageUrl);
  // Try the fast single-request players before the language-by-language ones.
  urls.sort(function (a, b) {
    return rank(a) - rank(b);
  });
  function rank(u) {
    if (/nekomux/i.test(u)) return 0;
    if (/player1\.php|zephyr|\/video\//i.test(u)) return 1;
    return 2;
  }
  if (!urls.length) {
    log("no player in", pageUrl);
    return [];
  }
  var streams = [];
  var seen = {};
  for (var i = 0; i < urls.length && streams.length < limit; i++) {
    if (budgetLeft() < 9000) break;
    var found = await resolveNewPlayer(urls[i], pageUrl);
    for (var k = 0; k < found.length && streams.length < limit; k++) {
      var playable = found[k];
      if (!playable || !playable.url || seen[playable.url]) continue;
      seen[playable.url] = true;
      streams.push(buildStream(meta, label, siteTag, playable.language || "", playable, pageUrl, domain));
    }
    // One working player is enough. The other ones are slow and often off.
    if (streams.length) break;
  }
  return streams;
}

async function resolveLink(link, pageUrl) {
  var url = link;
  if (/\/video\/[A-Za-z0-9_-]+/i.test(url)) {
    var direct = await zephyrResolve(url, pageUrl);
    if (direct) return { url: direct, kind: "hls" };
  }

  if (budgetLeft() < 12000) return null;
  var page = await httpGet(url, pageUrl);
  if (!page) return null;

  var inner = findPlayable(page.text);
  if (inner) return { url: inner, kind: /\.m3u8/i.test(inner) ? "hls" : "mp4" };

  var player = firstMatch(/["'](https?:\\?\/\\?\/[^"']*(?:\/video\/|\/player\/)[^"']*)["']/, page.text);
  if (player) {
    var cleaned = unescapeHtml(player.replace(/\\\//g, "/"));
    var got = await zephyrResolve(cleaned, page.url);
    if (got) return { url: got, kind: /\.m3u8/i.test(got) ? "hls" : "mp4" };
  }

  if (/abyssplayer/i.test(page.url)) {
    var abyss = await abyssResolve(page.url);
    if (abyss) return { url: abyss, kind: /\.m3u8/i.test(abyss) ? "hls" : "mp4" };
  }

  // Last chance: the page itself may host the player that needs one POST.
  var guessed = await zephyrResolve(page.url, pageUrl);
  if (guessed) return { url: guessed, kind: /\.m3u8/i.test(guessed) ? "hls" : "mp4" };
  return null;
}

/* --------------------------------------------------------------- streams */

function qualityOf(text) {
  var t = String(text || "");
  if (/2160p|4k/i.test(t)) return "2160p";
  if (/1080p/i.test(t)) return "1080p";
  if (/720p/i.test(t)) return "720p";
  if (/480p/i.test(t)) return "480p";
  return "";
}

function languageTag(name) {
  var t = String(name || "").toLowerCase();
  if (/multi/.test(t)) return "multi";
  if (/hindi/.test(t)) return "hi";
  if (/tamil/.test(t)) return "ta";
  if (/telugu/.test(t)) return "te";
  if (/malayalam/.test(t)) return "ml";
  if (/kannada/.test(t)) return "kn";
  if (/bengali/.test(t)) return "bn";
  if (/marathi/.test(t)) return "mr";
  if (/english/.test(t)) return "en";
  if (/japanese/.test(t)) return "ja";
  if (/korean/.test(t)) return "ko";
  return "hi";
}

function buildStream(meta, label, siteTag, language, playable, pageUrl, domain) {
  var quality = playable.quality || qualityOf(playable.url) || "HD";
  var lang = language || "";
  if (!lang && playable.languages && playable.languages.length) {
    lang = playable.languages.length > 2 ? "Multi Audio" : playable.languages.join(" + ");
  }
  var headBits = ["AnimeWorld " + quality];
  if (lang) headBits.push(lang);
  if (siteTag && siteTag !== "Movie") headBits.push(siteTag);
  headBits.push("DDL");
  var name = headBits.join(" • ") + "\n" + label;
  var titleBits = [label];
  if (lang) titleBits.push(lang);
  else if (siteTag && label.indexOf(siteTag) < 0) titleBits.push(siteTag);
  var headers = {
    "User-Agent": DESKTOP_UA,
    Referer: pageUrl || domain + "/",
    Origin: domain,
  };
  var descLines = [label];
  if (playable.languages && playable.languages.length) descLines.push("Audio: " + playable.languages.join(", "));
  else if (lang) descLines.push(lang);
  descLines.push(siteTag);
  descLines.push("AnimeWorld");
  return {
    name: name,
    title: titleBits.join(" - "),
    description: descLines.join("\n"),
    url: playable.url,
    quality: quality,
    size: "",
    language: lang ? languageTag(lang) : "multi",
    provider: "animeworld",
    type: playable.kind || "hls",
    headers: headers,
    behaviorHints: {
      filename: label.replace(/\s+/g, ".") + "." + (playable.kind === "mp4" ? "mp4" : "m3u8"),
      bingeGroup: ["animeworld", lang, quality].filter(Boolean).join("|"),
    },
  };
}

async function streamsFromPage(html, pageUrl, label, siteTag, meta, domain, limit) {
  var streams = [];
  var entries = playerEntries(html, pageUrl);
  if (!entries.length) {
    log("no player iframe in", pageUrl);
    return streams;
  }

  var targets = [];
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (/player1\.php\?data=/i.test(entry)) {
      var langs = parseLanguageBlob(entry);
      for (var k = 0; k < langs.length; k++) targets.push(langs[k]);
    } else {
      targets.push({ language: "", link: entry });
    }
  }
  if (!targets.length) {
    log("no player link in", pageUrl);
    return streams;
  }

  var seen = {};
  for (var t = 0; t < targets.length && streams.length < limit; t++) {
    if (budgetLeft() < 9000) break;
    var playable = await resolveLink(targets[t].link, pageUrl);
    if (!playable || !playable.url || seen[playable.url]) continue;
    seen[playable.url] = true;
    streams.push(buildStream(meta, label, siteTag, targets[t].language, playable, pageUrl, domain));
  }
  return streams;
}

/* ------------------------------------------------------------------ main */

async function getStreams(tmdbId, mediaType, season, episode) {
  try {
    START = now();
    var cfg = settings();
    var maxStreams = optInt(cfg.maxStreams, 6, 1, 20);
    var wantsMovie = !isTv(mediaType);
    var reqSeason = parseInt(season, 10) || 1;
    var reqEpisode = parseInt(episode, 10) || 1;

    var meta = await tmdbMeta(tmdbId, mediaType);
    if (!meta || !meta.title) {
      log("no TMDB metadata for", tmdbId);
      return [];
    }

    var domain = await pickDomain();
    var matches = await searchSite(domain, meta, wantsMovie);
    if (!matches.length) {
      log("no site match for", meta.title);
      return [];
    }
    var best = matches[0];
    log("match:", best.score, best.title, best.url);

    var page = await httpGet(best.url, domain + "/");
    if (!page) return [];
    var siteOrigin = originOf(page.url) || domain;

    // New theme: one page holds every episode, already in site numbering.
    if (isNewTheme(page.text)) {
      var newEps = parseNewEpisodes(page.text, siteOrigin);
      log("new theme:", newEps.length, "episodes on page");
      var newPick = null;
      var newTag = "";
      if (wantsMovie) {
        // A movie page often holds one entry for the movie itself.
        newPick = newEps.length ? newEps[0] : null;
        newTag = "Movie";
      } else if (newEps.length) {
        newPick = pickNewEpisode(newEps, reqSeason, reqEpisode, meta);
        if (newPick) newTag = newPick.season + "x" + newPick.episode;
        else {
          log("no episode for", reqSeason + "x" + reqEpisode, "in", newEps.length, "site episodes");
          return [];
        }
      } else {
        log("no episode list on", page.url);
        return [];
      }
      var newLabel = newTag === "Movie" ? meta.title + (meta.year ? " (" + meta.year + ")" : "") : meta.title + " " + newTag;
      var newPage = page;
      if (newPick) {
        log("episode:", newTag, newPick.url);
        if (budgetLeft() < 12000) return [];
        newPage = await httpGet(newPick.url, page.url);
        if (!newPage) return [];
      }
      var newStreams = await streamsFromNewPage(newPage.text, newPage.url, newLabel, newTag, meta, siteOrigin, maxStreams);
      log("streams:", newStreams.length, "for", newLabel);
      if (newStreams[0]) log("sample:", newStreams[0].name.replace(/\n/g, " | "), "|", newStreams[0].url.slice(0, 80));
      return newStreams;
    }

    if (best.kind === "movie") {
      var movieLabel = meta.title + (meta.year ? " (" + meta.year + ")" : "");
      var movieStreams = await streamsFromPage(page.text, page.url, movieLabel, "Movie", meta, siteOrigin, maxStreams);
      log("streams:", movieStreams.length, "for", movieLabel);
      return movieStreams;
    }

    var pick = await pickEpisode(siteOrigin, page.url, page.text, meta, reqSeason, reqEpisode);
    if (!pick) {
      log("no episode for", reqSeason + "x" + reqEpisode);
      return [];
    }
    var siteTag = pick.season + "x" + pick.episode;
    log("episode:", siteTag, pick.url);

    if (budgetLeft() < 12000) return [];
    var epPage = await httpGet(pick.url, page.url);
    if (!epPage) return [];

    var label = meta.title + " " + siteTag;
    var streams = await streamsFromPage(epPage.text, epPage.url, label, siteTag, meta, siteOrigin, maxStreams);
    log("streams:", streams.length, "for", label);
    if (streams[0]) log("sample:", streams[0].name.replace(/\n/g, " | "), "|", streams[0].url.slice(0, 80));
    return streams;
  } catch (e) {
    log("error:", e && e.message);
    return [];
  }
}

/* -------------------------------------------------------------- settings */

function onSettings() {
  return [
    { type: "header", label: "AnimeWorld" },
    {
      type: "select",
      key: "domain",
      label: "Site domain (auto if it fails)",
      defaultValue: DEFAULT_DOMAIN,
      options: [
        { label: "watchanimeworld.ro", value: "https://watchanimeworld.ro" },
        { label: "watchanimeworld.one", value: "https://watchanimeworld.one" },
        { label: "watchanimeworld.top", value: "https://watchanimeworld.top" },
        { label: "watchanimeworld.net", value: "https://watchanimeworld.net" },
      ],
    },
    {
      type: "select",
      key: "maxStreams",
      label: "Maximum results",
      defaultValue: "6",
      options: [
        { label: "3", value: "3" },
        { label: "6", value: "6" },
        { label: "10", value: "10" },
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
