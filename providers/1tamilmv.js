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
    var data = await getJson(TORRENTIO + "/stream/" + path + ".json");
    if (!data || !data.streams || !data.streams.length) {
      log("no torrents for", meta.imdb);
      return [];
    }

    var episodeText = meta.tv ? "S" + pad2(season || 1) + "E" + pad2(episode || 1) : "";
    var baseTitle = meta.title + (meta.tv ? " " + episodeText : meta.year ? " (" + meta.year + ")" : "");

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

      var quality = qualityOf(rel.tags + " " + rel.release);
      if (!quality) quality = "HD";
      var source = sourceOf(blend);
      var codec = codecOf(blend);
      var audio = audioOf(blend);
      var channels = channelsOf(blend);
      var hdr = hdrOf(blend);
      var langs = languageOf(blend, rel.flags);
      var flags = extraFlagsOf(blend);
      var size = sizeOf(s.title) || sizeOf(rel.tags);
      var seeds = parseInt(firstMatch(/👤\s*(\d+)/, String(s.title || "")), 10);
      if (isNaN(seeds) || seeds < 0) seeds = 0;
      var indexer = firstMatch(/⚙️\s*([^\n]+)/, String(s.title || "")).trim();

      // The file name holds the full release words that the site shows.
      // Keep it in the title, so Nuvio shows the release and its badges.
      var detail = fileName || rel.release || "";
      // Nuvio shows `name` as the first line and a details block under it, the
      // way the HdHub provider looks. The title stays a plain release name,
      // like the site writes it, so Nuvio can read the words in it.
      var siteName = detail || rel.release || baseTitle;
      // Nuvio keeps only name, title, quality, size and language from a plugin
      // stream: it drops description, seeders and behaviorHints. So the badge
      // words and the seed count go in the first line of `name`, which Nuvio
      // always shows and reads, and again in `title`.
      var headBits = ["1TamilMV " + quality];
      if (source) headBits.push(source);
      if (seeds) headBits.push("👤 " + seeds);
      if (size) headBits.push(size);
      if (codec) headBits.push(codec);
      if (audio) headBits.push(audio + (channels ? " " + channels : ""));
      else if (channels) headBits.push(channels);
      if (hdr.length) headBits.push(hdr.join(" "));
      if (flags.length) headBits.push(flags.join(" "));
      var nameBits = [headBits.join(" • ")];
      nameBits.push(siteName);
      var titleBits = [siteName];
      if (size) titleBits.push(size);
      if (seeds) titleBits.push("👤 " + seeds);
      var plainTitle = titleBits.join(" - ");

      var descLines = [];
      descLines.push(siteName);
      var tokenLine = [
        source,
        codec,
        audio ? audio + (channels ? " " + channels : "") : channels,
        hdr.join(" "),
        flags.join(" "),
      ].filter(Boolean).join(" | ");
      if (tokenLine) descLines.push(tokenLine);
      descLines.push(langs.length ? langs.join(" | ") : "Multi");
      var footBits = [];
      if (indexer) footBits.push(indexer);
      if (seeds) footBits.push("👤 " + seeds);
      if (footBits.length) descLines.push(footBits.join(" | "));

      var binge = ["1tamilmv", quality, source, codec, audio, channels].filter(Boolean).join("|");

      streams.push({
        name: nameBits.join("\n"),
        title: plainTitle,
        description: descLines.join("\n"),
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
